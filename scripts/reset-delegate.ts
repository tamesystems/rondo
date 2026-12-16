import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

import { parseCauses } from './andon.ts'
import { CAUGHT_BY, type LedgerEntry } from './defect-ledger.ts'
import {
  MAX_TRIES,
  appendPendingLedger,
  git,
  readLineState,
  recordReset,
  writeLineState,
} from './line-state.ts'

// Back to the start: a delegated attempt that failed its gate or review is thrown away, not
// patched. The branch and its worktree are deleted, the cause goes to the defect ledger, and the
// next try needs a changed brief (`pnpm run brief -- --fill --task=<id>` refuses a brief it already
// sent) or a commit that adds the check catching this cause. The third reset escalates the task to
// the user: by then the spec, not the agent, is the likely problem.
//
//   pnpm run reset:delegate -- <task> --branch=<branch> --cause=<cause>[,<cause>] \
//     --caught-by=<gate|review|...> --poka-yoke=<brief|commit sha> --note="what went wrong"

export interface WorktreeEntry {
  readonly path: string
  readonly branch: string | undefined
}

export function parseWorktrees(porcelain: string): readonly WorktreeEntry[] {
  return porcelain
    .split('\n\n')
    .map((block) => block.split('\n'))
    .filter((lines) => lines[0]?.startsWith('worktree ') === true)
    .map((lines) => ({
      path: (lines[0] ?? '').slice('worktree '.length),
      branch: lines.find((line) => line.startsWith('branch '))?.slice('branch refs/heads/'.length),
    }))
}

/** Refuses to throw away main, the checkout this runs in, or the repository's main worktree. */
export function resetRefusal(
  branch: string,
  worktrees: readonly WorktreeEntry[],
  currentBranch: string,
): string | undefined {
  if (branch === '' || branch === 'main' || branch === 'master') {
    return `Refusing to reset "${branch}": only delegated branches are thrown away.`
  }
  if (branch === currentBranch) {
    return `Refusing to reset "${branch}": it is checked out here. Run this from the main checkout.`
  }
  if (worktrees[0]?.branch === branch) {
    return `Refusing to reset "${branch}": it is checked out in the repository's main worktree.`
  }
  return undefined
}

export function pokaYokeRefusal(
  value: string,
  commitExists: (sha: string) => boolean,
): string | undefined {
  if (value === 'brief') {
    return undefined
  }
  if (value === '') {
    return 'A reset needs --poka-yoke=brief (the next brief will change) or --poka-yoke=<commit> (the check that now catches this).'
  }
  return commitExists(value)
    ? undefined
    : `--poka-yoke=${value} is neither "brief" nor a known commit.`
}

function flag(args: readonly string[], name: string): string {
  return args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? ''
}

function deleteBranch(root: string, branch: string, worktrees: readonly WorktreeEntry[]): void {
  const worktree = worktrees.find((entry) => entry.branch === branch)
  if (worktree !== undefined) {
    spawnSync('git', ['worktree', 'remove', '--force', worktree.path], {
      cwd: root,
      stdio: 'inherit',
    })
  }
  if (git(root, ['rev-parse', '--verify', `refs/heads/${branch}`]) !== undefined) {
    spawnSync('git', ['branch', '-D', branch], { cwd: root, stdio: 'inherit' })
  }
}

interface ResetArgs {
  readonly task: string
  readonly branch: string
  readonly causes: LedgerEntry['causes']
  readonly caughtBy: NonNullable<LedgerEntry['caughtBy']>
  readonly pokaYoke: string
  readonly note: string
}

function parseResetArgs(args: readonly string[]): ResetArgs {
  const task = args.find((arg) => !arg.startsWith('--')) ?? ''
  const caughtBy = flag(args, 'caught-by')
  const causes = parseCauses(flag(args, 'cause'))
  if (task === '' || causes.length === 0 || !(CAUGHT_BY as readonly string[]).includes(caughtBy)) {
    throw new Error(
      `Usage: pnpm run reset:delegate -- <task> --branch=<branch> --cause=<cause> --caught-by=<${CAUGHT_BY.join('|')}> --poka-yoke=<brief|sha> --note="..."`,
    )
  }
  return {
    task,
    branch: flag(args, 'branch'),
    causes,
    caughtBy: caughtBy as ResetArgs['caughtBy'],
    pokaYoke: flag(args, 'poka-yoke'),
    note: flag(args, 'note'),
  }
}

function refusalFor(
  root: string,
  args: ResetArgs,
  worktrees: readonly WorktreeEntry[],
): string | undefined {
  const current = git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])?.trim() ?? ''
  const exists = (sha: string): boolean =>
    git(root, ['rev-parse', '--verify', `${sha}^{commit}`]) !== undefined
  return resetRefusal(args.branch, worktrees, current) ?? pokaYokeRefusal(args.pokaYoke, exists)
}

function main(): void {
  const root = resolve('.')
  const args = parseResetArgs(process.argv.slice(2))
  const worktrees = parseWorktrees(git(root, ['worktree', 'list', '--porcelain']) ?? '')
  const refusal = refusalFor(root, args, worktrees)
  const transition = recordReset(readLineState(root), args.task)
  if (refusal !== undefined) {
    throw new Error(refusal)
  }
  if (!transition.ok) {
    throw new Error(transition.refusal)
  }
  deleteBranch(root, args.branch, worktrees)
  const entry: LedgerEntry = {
    date: new Date().toISOString().slice(0, 10),
    task: args.task,
    result: 'reset',
    rounds: 1,
    causes: args.causes,
    caughtBy: args.caughtBy,
    note: `${args.note} Poka-yoke: ${args.pokaYoke}.`.trim(),
  }
  appendPendingLedger(root, entry)
  writeLineState(root, transition.state, { event: 'reset', ...args })
  const tries = transition.state.tasks[args.task]?.tries ?? 0
  process.stdout.write(
    transition.escalated === true
      ? `Task ${args.task} used all ${MAX_TRIES} tries and is escalated: ask the user about the spec before any further brief.\n`
      : `Reset ${args.task}: ${args.branch} deleted; ${MAX_TRIES - tries} of ${MAX_TRIES} tries left. Start the next try from main with a changed brief.\n`,
  )
}

if (import.meta.main) {
  try {
    main()
  } catch (caught: unknown) {
    process.stderr.write(`${caught instanceof Error ? caught.message : String(caught)}\n`)
    process.exit(1)
  }
}
