import { resolve } from 'node:path'

import { readReceipt } from './delegate-gate.ts'
import { CAUSES, type LedgerEntry } from './defect-ledger.ts'
import {
  MAX_TRIES,
  appendPendingLedger,
  clearAndon,
  describeAndon,
  git,
  pullAndon,
  readLineState,
  writeLineState,
  type LineState,
} from './line-state.ts'

// The andon cord for delegated work.
//
//   pnpm run andon                                   line status (exit 1 while stopped)
//   pnpm run andon -- pull --reason="..." [--commit=<sha>]
//   pnpm run andon -- clear --cause=<ledger cause>[,<cause>] --poka-yoke="<commit or brief change>" --note="..."
//
// `gate:main` pulls the cord itself when main fails. While it is pulled, briefs are refused and
// only a merge marked --fixes-andon may land. Clearing needs main gated green again, the cause, and
// the mistake-proofing that stops it recurring; it records a pending defect-ledger entry.

export function parseCauses(value: string | undefined): LedgerEntry['causes'] {
  const causes = (value ?? '')
    .split(',')
    .map((cause) => cause.trim())
    .filter((cause) => cause !== '')
  for (const cause of causes) {
    if (!(CAUSES as readonly string[]).includes(cause)) {
      throw new Error(`Unknown cause "${cause}". Use one of: ${CAUSES.join(', ')}`)
    }
  }
  return causes as LedgerEntry['causes']
}

export function formatStatus(state: LineState): string {
  const lines = [
    state.andon === null ? 'Line: RUNNING' : `Line: STOPPED. ${describeAndon(state.andon)}`,
  ]
  for (const [task, entry] of Object.entries(state.tasks)) {
    const status = entry.escalated
      ? 'ESCALATED to the user'
      : `${MAX_TRIES - entry.tries} of ${MAX_TRIES} tries left`
    const locked = Object.keys(entry.locked).length
    lines.push(
      `  ${task}: ${status}; ${entry.briefIds.length} brief(s); ${locked} locked test file(s)`,
    )
  }
  return lines.join('\n')
}

function flag(args: readonly string[], name: string): string | undefined {
  return args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
}

function pull(root: string, args: readonly string[]): void {
  const reason = flag(args, 'reason') ?? ''
  if (reason.trim() === '') {
    throw new Error('Pulling the cord needs --reason="<what is abnormal>".')
  }
  const andon = {
    reason,
    commit: flag(args, 'commit') ?? null,
    pulledBy: 'orchestrator' as const,
    pulledAt: new Date().toISOString(),
  }
  const result = pullAndon(readLineState(root), andon)
  if (!result.ok) {
    throw new Error(result.refusal)
  }
  writeLineState(root, result.state, { event: 'andon-pulled', ...andon })
  process.stdout.write(`${describeAndon(andon)}\n`)
}

function clear(root: string, args: readonly string[]): void {
  const state = readLineState(root)
  const mainSha = git(root, ['rev-parse', 'main'])?.trim() ?? ''
  const causes = parseCauses(flag(args, 'cause'))
  const pokaYoke = flag(args, 'poka-yoke') ?? ''
  const result = clearAndon(state, {
    mainGreen: readReceipt(root, mainSha)?.passed === true,
    cause: causes.join(','),
    pokaYoke,
  })
  if (!result.ok || state.andon === null) {
    throw new Error(result.ok ? 'The line is not stopped.' : result.refusal)
  }
  const entry: LedgerEntry = {
    date: new Date().toISOString().slice(0, 10),
    task: `andon: ${state.andon.reason}`,
    result: 'found-on-main',
    rounds: 0,
    causes,
    caughtBy: state.andon.pulledBy === 'gate' ? 'gate' : 'review',
    note: `${flag(args, 'note') ?? ''} Poka-yoke: ${pokaYoke}. Main green again at ${mainSha.slice(0, 12)}.`.trim(),
  }
  appendPendingLedger(root, entry)
  writeLineState(root, result.state, { event: 'andon-cleared', causes, pokaYoke, mainSha })
  process.stdout.write(
    `Line running again at main ${mainSha.slice(0, 12)}. Ledger entry pending; flush it with \`pnpm run defects -- --flush\`.\n`,
  )
}

function main(): void {
  const root = resolve('.')
  const [command, ...args] = process.argv.slice(2)
  if (command === 'pull') {
    pull(root, args)
  } else if (command === 'clear') {
    clear(root, args)
  } else {
    const state = readLineState(root)
    process.stdout.write(`${formatStatus(state)}\n`)
    process.exit(state.andon === null ? 0 : 1)
  }
}

if (import.meta.main) {
  try {
    main()
  } catch (caught: unknown) {
    process.stderr.write(`${caught instanceof Error ? caught.message : String(caught)}\n`)
    process.exit(1)
  }
}
