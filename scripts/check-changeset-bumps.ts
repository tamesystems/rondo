import { resolve } from 'node:path'

import { gitAt, type Git } from '../packages/rondo-packager/src/index.ts'

// Compares public API report (.api.md) diffs with Changeset bump types using a conservative
// heuristic: every exported declaration block is a surface entry, so any edit to its signature,
// members, or release tag is treated as a changed export. Removing or changing an export needs
// major at 1.0+ or minor below 1.0 (documented package compatibility policy); adding an export
// needs at least minor.

export const BUMPS = ['patch', 'minor', 'major'] as const
export type Bump = (typeof BUMPS)[number]

const BUMP_RANK: Readonly<Record<Bump, number>> = { patch: 1, minor: 2, major: 3 }
const DECLARATION_RE =
  /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:class|const|enum|function|interface|let|type|var|namespace)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/
const REEXPORT_RE = /^export\s*\{\s*([^}]+)\s*\}\s*;?$/
const CHANGESET_LINE_RE = /^\s*(?:"([^"]+)"|'([^']+)'|([^:\s]+))\s*:\s*([A-Za-z]+)\s*$/
const REPORT_PATH_RE = /^packages\/([^/]+)\/etc\/.+\.api\.md$/

export interface ApiReportSnapshot {
  readonly reportPath: string
  readonly packageName: string
  readonly packageVersion: string
  readonly before: string | undefined
  readonly after: string | undefined
}

export interface ChangesetSnapshot {
  readonly path: string
  readonly content: string
}

export interface ApiReportDiff {
  readonly addedExports: readonly string[]
  readonly removedExports: readonly string[]
  readonly changedExports: readonly string[]
}

export interface ChangesetCheckResult {
  readonly ok: boolean
  readonly failures: string[]
}

function netBraces(line: string): number {
  let depth = 0
  let quote: string | undefined
  let escaped = false
  for (const char of line) {
    if (quote !== undefined) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === quote) {
        quote = undefined
      }
    } else if (char === '"' || char === "'" || char === '`') {
      quote = char
    } else if (char === '{') {
      depth += 1
    } else if (char === '}') {
      depth -= 1
    }
  }
  return depth
}

function collectDeclaration(
  lines: readonly string[],
  start: number,
): { block: string; next: number } {
  const block: string[] = []
  let depth = 0
  let cursor = start
  while (cursor < lines.length) {
    const current = lines[cursor] ?? ''
    block.push(current.trimEnd())
    depth += netBraces(current)
    cursor += 1
    const trimmed = current.trimEnd()
    if (depth <= 0 && (trimmed.endsWith(';') || trimmed.endsWith('}'))) {
      break
    }
  }
  return { block: block.join('\n').trim(), next: cursor }
}

function recordReexport(line: string, exports: Map<string, string>): void {
  const match = REEXPORT_RE.exec(line)
  if (match === null) {
    return
  }
  for (const raw of (match[1] ?? '').split(',')) {
    const name = raw
      .trim()
      .split(/\s+as\s+/)
      .at(-1)
      ?.trim()
    if (name !== undefined && name !== '') {
      exports.set(name, line.trim())
    }
  }
}

/** Extracts every top-level exported declaration block keyed by exported symbol name. */
export function parseApiReportExports(content: string): ReadonlyMap<string, string> {
  const lines = content.replaceAll('\r\n', '\n').split('\n')
  const exports = new Map<string, string>()
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (REEXPORT_RE.test(line)) {
      recordReexport(line, exports)
      index += 1
      continue
    }
    const declaration = DECLARATION_RE.exec(line)
    if (declaration?.[1] === undefined) {
      index += 1
      continue
    }
    const collected = collectDeclaration(lines, index)
    exports.set(declaration[1], collected.block)
    index = collected.next
  }
  return exports
}

export function diffApiReports(
  before: string | undefined,
  after: string | undefined,
): ApiReportDiff {
  const beforeExports =
    before === undefined ? new Map<string, string>() : parseApiReportExports(before)
  const afterExports =
    after === undefined ? new Map<string, string>() : parseApiReportExports(after)
  const addedExports: string[] = []
  const removedExports: string[] = []
  const changedExports: string[] = []
  for (const [name, block] of afterExports) {
    const previous = beforeExports.get(name)
    if (previous === undefined) {
      addedExports.push(name)
    } else if (previous !== block) {
      changedExports.push(name)
    }
  }
  for (const name of beforeExports.keys()) {
    if (!afterExports.has(name)) {
      removedExports.push(name)
    }
  }
  return {
    addedExports: addedExports.toSorted(),
    removedExports: removedExports.toSorted(),
    changedExports: changedExports.toSorted(),
  }
}

function frontmatterLines(content: string): readonly string[] | undefined {
  const lines = content.replaceAll('\r\n', '\n').split('\n')
  const start = lines.findIndex((line) => line.trim() === '---')
  if (start < 0) {
    return undefined
  }
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => line.trim() === '---')
  return end < 0 ? undefined : rest.slice(0, end)
}

function parseChangesetLine(line: string): { packageName: string; bump: Bump } | undefined {
  const match = CHANGESET_LINE_RE.exec(line)
  const packageName = match?.[1] ?? match?.[2] ?? match?.[3]
  const rawBump = match?.[4]
  if (packageName === undefined || rawBump === undefined || !BUMPS.includes(rawBump as Bump)) {
    return undefined
  }
  return { packageName, bump: rawBump as Bump }
}

function parseChangesetFile(
  file: ChangesetSnapshot,
  bumps: Map<string, Bump>,
  failures: string[],
): void {
  const lines = frontmatterLines(file.content)
  if (lines === undefined) {
    failures.push(`${file.path}: missing Changeset frontmatter`)
    return
  }
  for (const line of lines) {
    if (line.trim() === '' || line.trim().startsWith('#')) {
      continue
    }
    const parsed = parseChangesetLine(line)
    if (parsed === undefined) {
      failures.push(`${file.path}: invalid Changeset line "${line.trim()}"`)
      continue
    }
    const current = bumps.get(parsed.packageName)
    if (current === undefined || BUMP_RANK[parsed.bump] > BUMP_RANK[current]) {
      bumps.set(parsed.packageName, parsed.bump)
    }
  }
}

export function parseChangesets(files: readonly ChangesetSnapshot[]): {
  readonly bumps: ReadonlyMap<string, Bump>
  readonly failures: string[]
} {
  const bumps = new Map<string, Bump>()
  const failures: string[] = []
  for (const file of files) {
    parseChangesetFile(file, bumps, failures)
  }
  return { bumps, failures }
}

export function requiredBumpForDiff(diff: ApiReportDiff, packageVersion: string): Bump | undefined {
  const breaking = diff.removedExports.length > 0 || diff.changedExports.length > 0
  const added = diff.addedExports.length > 0
  if (!breaking && !added) {
    return undefined
  }
  if (breaking) {
    const major = Number(packageVersion.split('.')[0] ?? '0')
    return major >= 1 ? 'major' : 'minor'
  }
  return 'minor'
}

function describeDiff(diff: ApiReportDiff): string {
  const parts: string[] = []
  if (diff.removedExports.length > 0) {
    parts.push(`removed export ${diff.removedExports.map((name) => `"${name}"`).join(', ')}`)
  }
  if (diff.changedExports.length > 0) {
    parts.push(`changed export ${diff.changedExports.map((name) => `"${name}"`).join(', ')}`)
  }
  if (diff.addedExports.length > 0) {
    parts.push(`added export ${diff.addedExports.map((name) => `"${name}"`).join(', ')}`)
  }
  return parts.join('; ')
}

export function checkApiChangesAgainstChangesets(
  reports: readonly ApiReportSnapshot[],
  changesets: readonly ChangesetSnapshot[],
): ChangesetCheckResult {
  const parsed = parseChangesets(changesets)
  const failures = [...parsed.failures]
  for (const report of reports) {
    const diff = diffApiReports(report.before, report.after)
    const required = requiredBumpForDiff(diff, report.packageVersion)
    if (required === undefined) {
      continue
    }
    const label = `${report.reportPath} (${report.packageName}@${report.packageVersion})`
    const actual = parsed.bumps.get(report.packageName)
    if (actual === undefined) {
      failures.push(
        `${label}: ${describeDiff(diff)} requires at least a ${required} bump, but no Changeset covers ${report.packageName}`,
      )
    } else if (BUMP_RANK[actual] < BUMP_RANK[required]) {
      failures.push(
        `${label}: ${describeDiff(diff)} requires at least a ${required} bump under the package compatibility policy, but Changeset bumps provide ${actual}`,
      )
    }
  }
  return { ok: failures.length === 0, failures }
}

function gitShow(git: Git, ref: string, path: string): string | undefined {
  return git(['show', `${ref}:${path}`])
}

function listTreeFiles(git: Git, ref: string, path: string): readonly string[] {
  const output = git(['ls-tree', '-r', '--name-only', ref, '--', path])
  return output === undefined || output === '' ? [] : output.split('\n').filter(Boolean)
}

function packageIdentity(
  git: Git,
  base: string,
  head: string,
  packageDir: string,
): { readonly name: string; readonly version: string } {
  const packagePath = `packages/${packageDir}/package.json`
  const raw = gitShow(git, base, packagePath) ?? gitShow(git, head, packagePath)
  if (raw === undefined) {
    throw new Error(`Could not read ${packagePath} at ${base} or ${head}.`)
  }
  const parsed = JSON.parse(raw) as { readonly name?: unknown; readonly version?: unknown }
  if (typeof parsed.name !== 'string' || typeof parsed.version !== 'string') {
    throw new Error(`${packagePath} is missing a string name or version.`)
  }
  return { name: parsed.name, version: parsed.version }
}

function collectReportSnapshots(
  git: Git,
  base: string,
  head: string,
): readonly ApiReportSnapshot[] {
  const paths = new Set([
    ...listTreeFiles(git, base, 'packages'),
    ...listTreeFiles(git, head, 'packages'),
  ])
  const identities = new Map<string, { readonly name: string; readonly version: string }>()
  const snapshots: ApiReportSnapshot[] = []
  for (const reportPath of [...paths].toSorted()) {
    const match = REPORT_PATH_RE.exec(reportPath)
    const packageDir = match?.[1]
    if (packageDir === undefined) {
      continue
    }
    const before = gitShow(git, base, reportPath)
    const after = gitShow(git, head, reportPath)
    if (before === after) {
      continue
    }
    let identity = identities.get(packageDir)
    if (identity === undefined) {
      identity = packageIdentity(git, base, head, packageDir)
      identities.set(packageDir, identity)
    }
    snapshots.push({
      reportPath,
      packageName: identity.name,
      packageVersion: identity.version,
      before,
      after,
    })
  }
  return snapshots
}

function collectChangesetSnapshots(
  git: Git,
  base: string,
  head: string,
): readonly ChangesetSnapshot[] {
  const headFiles = listTreeFiles(git, head, '.changeset')
  const snapshots: ChangesetSnapshot[] = []
  for (const path of headFiles.toSorted()) {
    if (!path.endsWith('.md') || path === '.changeset/README.md') {
      continue
    }
    const content = gitShow(git, head, path)
    if (content === undefined || content === gitShow(git, base, path)) {
      continue
    }
    snapshots.push({ path, content })
  }
  return snapshots
}

function flagValue(args: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`
  return args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length)
}

function main(): void {
  const args = process.argv.slice(2)
  const base = flagValue(args, 'base') ?? process.env.BASE_SHA
  const head = flagValue(args, 'head') ?? process.env.HEAD_SHA ?? 'HEAD'
  if (base === undefined || base === '') {
    process.stderr.write('Usage: check-changeset-bumps.ts --base=<sha> [--head=<sha>]\n')
    process.exit(1)
  }
  const git = gitAt(resolve('.'))
  const reports = collectReportSnapshots(git, base, head)
  const changesets = collectChangesetSnapshots(git, base, head)
  const result = checkApiChangesAgainstChangesets(reports, changesets)
  if (!result.ok) {
    process.stderr.write(`${result.failures.join('\n')}\n`)
    process.exitCode = 1
    return
  }
  process.stdout.write(
    `Public API Changeset bumps verified (${reports.length} changed report(s), ${changesets.length} Changeset file(s)).\n`,
  )
}

if (import.meta.main) {
  try {
    main()
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? (caught.message ?? String(caught)) : String(caught)
    process.stderr.write(`${detail}\n`)
    process.exit(1)
  }
}
