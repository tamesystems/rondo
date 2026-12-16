import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { isTestFile } from './delegate-hygiene.ts'
import { git, readLineState, recordBrief, sha256, writeLineState } from './line-state.ts'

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
const REQUIRED_SECTIONS = ['Goal', 'Acceptance tests', 'Out of scope', 'Files', 'Report'] as const

export function briefId(body: string): string {
  return createHash('sha256').update(body).digest('hex').slice(0, 12)
}

export function fillBrief(draft: string, standingRules: string): string {
  if (!draft.includes(MARKER)) {
    throw new Error(`The draft has no ${MARKER} line; copy .agents/delegation/BRIEF_TEMPLATE.md.`)
  }
  const body = `${draft.replace(MARKER, `${START}\n${standingRules.trim()}\n${END}`).trimEnd()}\n`
  return `${body}\nEND OF BRIEF ${briefId(body)}\n`
}

function sectionBody(brief: string, title: string): string | undefined {
  const match = new RegExp(
    `^## ${title}\\s*$([\\s\\S]*?)(?=^## |${START}|^END OF BRIEF)`,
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
  const own = checkStandingRules(brief, standingRules, problems)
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
  const brief = fill ? fillBrief(text, standingRules) : text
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
