import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { isTestFile } from './delegate-hygiene.ts'
import { git, readLineState, recordBrief, sha256, writeLineState } from './line-state.ts'
import { MUTANTS } from './mutants.ts'

// Builds and checks briefs for delegated agents (.agents/delegation/BRIEF_TEMPLATE.md).
//
//   node scripts/check-brief.ts --fill draft.md > brief.md   inserts the standing rules and the id line
//   node scripts/check-brief.ts brief.md                     checks a brief before it is sent
//
// The last line, `END OF BRIEF <id>`, is a hash of everything above it. An agent echoes the id in
// its report, so a brief cut off or changed in transit shows up as a missing or different id.
//
//   node scripts/check-brief.ts --fill --task=<id> draft.md > brief.md
//
// With --task, the brief is recorded against the task: it is refused while the andon is pulled
// (unless it is the fix that restarts the line: add --fixes-andon),
// after the task's last try, or if this exact brief was already sent (change it before a retry).
// Test files listed under an optional `## Locked tests` section must be committed at HEAD; their
// content is hashed, and `gate:delegate --task=<id>` fails if the agent's branch changes them.

const START = '<!-- standing-rules:start -->'
const END = '<!-- standing-rules:end -->'
const MARKER = '<!-- standing-rules -->'
const GUARDS_START = '<!-- auto-guards:start -->'
const GUARDS_END = '<!-- auto-guards:end -->'
const REQUIRED_SECTIONS = ['Goal', 'Acceptance tests', 'Out of scope', 'Files', 'Report'] as const
const REPO_FILE_RE = /(?:packages|apps|scripts|e2e|docs)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+/g

interface EffectAllowlistEntry {
  readonly file: string
  readonly symbol?: string | undefined
  readonly reason?: string | undefined
}

export function briefId(body: string): string {
  return createHash('sha256').update(body).digest('hex').slice(0, 12)
}

/** Extracts repo-relative file paths referenced inside the brief's `## Files` section. */
export function briefFilePaths(brief: string): readonly string[] {
  const filesBody = sectionBody(brief, 'Files') ?? ''
  return [...new Set([...filesBody.matchAll(REPO_FILE_RE)].map((match) => match[0]))]
}

/** Builds an auto-injected warning block for mutant anchors and effect-gateway allowlist entries. */
export function buildAutoGuardsSection(root: string, filePaths: readonly string[]): string {
  if (filePaths.length === 0) {
    return ''
  }
  const wanted = new Set(filePaths)
  const matchingMutants = MUTANTS.filter((mutant) => wanted.has(mutant.file))
  const allowlistPath = join(root, 'docs', 'verifiability', 'effect-gateway-allowlist.json')
  let matchingAllowlist: readonly EffectAllowlistEntry[] = []
  if (existsSync(allowlistPath)) {
    try {
      const parsed = JSON.parse(readFileSync(allowlistPath, 'utf8')) as {
        readonly entries?: readonly EffectAllowlistEntry[]
      }
      matchingAllowlist = (parsed.entries ?? []).filter((entry) => wanted.has(entry.file))
    } catch {
      matchingAllowlist = []
    }
  }
  if (matchingMutants.length === 0 && matchingAllowlist.length === 0) {
    return ''
  }
  const lines: string[] = [
    GUARDS_START,
    '## Auto-detected guard anchors (preserve verbatim or update with passing gate)',
  ]
  if (matchingMutants.length > 0) {
    lines.push(
      '',
      '### `scripts/mutants.ts` anchors in your Files list',
      'Refactoring these exact strings without updating `scripts/mutants.ts` fails `scripts/mutants.test.ts`:',
    )
    for (const mutant of matchingMutants) {
      const snippet = mutant.find.replaceAll('\n', '\\n')
      lines.push(`- \`${mutant.file}\` (\`${mutant.name}\`): \`${snippet}\``)
    }
  }
  if (matchingAllowlist.length > 0) {
    lines.push(
      '',
      '### `docs/verifiability/effect-gateway-allowlist.json` entries in your Files list',
      'Keep these call sites intact unless your Goal explicitly burns them down:',
    )
    for (const entry of matchingAllowlist) {
      const symbol = entry.symbol ? ` (${entry.symbol})` : ''
      lines.push(`- \`${entry.file}\`${symbol}`)
    }
  }
  lines.push(GUARDS_END)
  return lines.join('\n')
}

export function fillBrief(draft: string, standingRules: string, autoGuards = ''): string {
  if (!draft.includes(MARKER)) {
    throw new Error(`The draft has no ${MARKER} line; copy .agents/delegation/BRIEF_TEMPLATE.md.`)
  }
  const cleanedDraft = draft.replace(
    new RegExp(`\n*${GUARDS_START}[\\s\\S]*?${GUARDS_END}\n*`, 'g'),
    '\n',
  )
  const injected = autoGuards.trim()
  const replacement =
    injected !== ''
      ? `${injected}\n\n${START}\n${standingRules.trim()}\n${END}`
      : `${START}\n${standingRules.trim()}\n${END}`
  const body = `${cleanedDraft.replace(MARKER, replacement).trimEnd()}\n`
  return `${body}\nEND OF BRIEF ${briefId(body)}\n`
}

function sectionBody(brief: string, title: string): string | undefined {
  const match = new RegExp(
    `^## ${title}\\s*$([\\s\\S]*?)(?=^## |${START}|${GUARDS_START}|^END OF BRIEF)`,
    'm',
  ).exec(brief)
  return match?.[1]
}

function checkIdLine(brief: string, problems: string[]): void {
  const lines = brief.trimEnd().split('\n')
  const last = lines.at(-1) ?? ''
  const id = /^END OF BRIEF ([0-9a-f]{12})$/.exec(last)?.[1]
  if (id === undefined) {
    problems.push('The last line must be `END OF BRIEF <id>`; build the brief with --fill.')
    return
  }
  const body = `${lines.slice(0, -1).join('\n').trimEnd()}\n`
  if (briefId(body) !== id) {
    problems.push(
      'The brief changed after --fill (its id no longer matches); rebuild it with --fill.',
    )
  }
}

function checkStandingRules(brief: string, standingRules: string, problems: string[]): string {
  const start = brief.indexOf(START)
  const end = brief.indexOf(END)
  if (start === -1 || end === -1 || end < start) {
    problems.push('The standing rules are missing; build the brief with --fill.')
    return brief
  }
  if (brief.slice(start + START.length, end).trim() !== standingRules.trim()) {
    problems.push(
      'The standing rules differ from .agents/delegation/STANDING_RULES.md; rebuild with --fill.',
    )
  }
  return brief.slice(0, start) + brief.slice(end + END.length)
}

function checkSections(own: string, problems: string[]): void {
  for (const title of REQUIRED_SECTIONS) {
    const body = sectionBody(own, title)
    if (body === undefined || body.trim() === '') {
      problems.push(`Section "## ${title}" is missing or empty.`)
    }
  }
  const acceptance = sectionBody(own, 'Acceptance tests') ?? ''
  if (!/^\s*\d+\.\s+\S/m.test(acceptance)) {
    problems.push('Acceptance tests need at least one numbered, observable behaviour.')
  }
}

/** Returns every problem with a brief; an empty list means it is ready to send. */
export function checkBrief(brief: string, standingRules: string): readonly string[] {
  const problems: string[] = []
  checkIdLine(brief, problems)
  const own = checkStandingRules(brief, standingRules, problems).replace(
    new RegExp(`${GUARDS_START}[\\s\\S]*?${GUARDS_END}`, 'g'),
    '',
  )
  checkSections(own, problems)
  const placeholder = own.replace(/<!--[\s\S]*?-->/g, '').match(/<[A-Z][^<>\n]*>|\.\.\.\s*$/m)
  if (placeholder !== null) {
    problems.push(`Unfilled template placeholder: ${placeholder[0].trim()}`)
  }
  const invite =
    /\bmaxGaps\b|\b(?:remove|close|delete|lower)\b[^.\n]{0,40}\b(?:gap|ceiling|ratchet)/i.exec(own)
  if (invite !== null) {
    problems.push(
      `Evidence decisions belong to the orchestrator; do not ask the agent to "${invite[0]}".`,
    )
  }
  return problems
}

/** Paths listed as `- path` under `## Locked tests`, if the brief has that section. */
export function lockedTestPaths(brief: string): readonly string[] {
  const body = sectionBody(brief, 'Locked tests') ?? ''
  return [...body.matchAll(/^\s*-\s+`?([^`\s]+)`?\s*$/gm)].map((match) => match[1] ?? '')
}

function lockTests(root: string, brief: string): Record<string, string> {
  const locked: Record<string, string> = {}
  for (const path of lockedTestPaths(brief)) {
    const content = git(root, ['show', `HEAD:${path}`])
    if (!isTestFile(path) || content === undefined) {
      throw new Error(
        `Locked test ${path} must be a test file committed at HEAD before the brief goes out.`,
      )
    }
    locked[path] = sha256(content)
  }
  return locked
}

function recordTask(root: string, task: string, brief: string, fixesAndon: boolean): void {
  const id = /END OF BRIEF ([0-9a-f]{12})/.exec(brief)?.[1] ?? ''
  const locked = lockTests(root, brief)
  const result = recordBrief(readLineState(root), task, id, locked, { fixesAndon })
  if (!result.ok) {
    process.stderr.write(`Brief refused: ${result.refusal}\n`)
    process.exit(1)
  }
  writeLineState(root, result.state, {
    event: 'brief',
    task,
    briefId: id,
    fixesAndon,
    locked: Object.keys(locked),
  })
}

function main(): void {
  const root = resolve(import.meta.dirname, '..')
  const standingRules = readFileSync(
    join(root, '.agents', 'delegation', 'STANDING_RULES.md'),
    'utf8',
  )
  const args = process.argv.slice(2)
  const fill = args.includes('--fill')
  const file = args.find((arg) => !arg.startsWith('--'))
  if (file === undefined) {
    throw new Error('Usage: node scripts/check-brief.ts [--fill] <brief.md>')
  }
  const text = readFileSync(file, 'utf8')
  const autoGuards = fill ? buildAutoGuardsSection(root, briefFilePaths(text)) : ''
  const brief = fill ? fillBrief(text, standingRules, autoGuards) : text
  const problems = checkBrief(brief, standingRules)
  if (problems.length > 0) {
    process.stderr.write(
      `Brief not ready:\n${problems.map((problem) => `  - ${problem}`).join('\n')}\n`,
    )
    process.exit(1)
  }
  const task = args.find((arg) => arg.startsWith('--task='))?.slice('--task='.length)
  if (task !== undefined) {
    recordTask(resolve('.'), task, brief, args.includes('--fixes-andon'))
  }
  if (fill) {
    process.stdout.write(brief)
    return
  }
  const id = /END OF BRIEF ([0-9a-f]{12})/.exec(brief)?.[1] ?? ''
  process.stdout.write(`Brief ready: id ${id}, ${brief.length} characters.\n`)
}

if (import.meta.main) {
  main()
}
