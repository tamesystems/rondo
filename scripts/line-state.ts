import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

// Shared state for the delegated-work line, kept in <git-common-dir>/delegate-gate so every
// worktree of the repository sees the same thing at once:
//
//   - the andon: when it is pulled the line is stopped. Briefs are refused and only the merge
//     that fixes the stop is allowed, until main is gated green again and the stop is cleared
//     with its cause and the mistake-proofing that prevents it (scripts/andon.ts);
//   - per task: how many tries it has used (three, then it goes to the user), the ids of the
//     briefs it was sent, and the hashes of its locked acceptance tests.

export const MAX_TRIES = 3

export function git(root: string, args: readonly string[]): string | undefined {
  const run = spawnSync('git', [...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
  })
  return run.status === 0 ? run.stdout : undefined
}

export function receiptDir(root: string): string {
  const common = git(root, ['rev-parse', '--git-common-dir'])?.trim()
  if (common === undefined || common === '') {
    throw new Error('Not a git repository; no line state can be kept.')
  }
  return join(isAbsolute(common) ? common : resolve(root, common), 'delegate-gate')
}

export interface Andon {
  readonly reason: string
  readonly commit: string | null
  readonly pulledBy: 'gate' | 'orchestrator'
  readonly pulledAt: string
}

export interface TaskState {
  readonly tries: number
  readonly briefIds: readonly string[]
  readonly locked: Readonly<Record<string, string>>
  readonly escalated: boolean
}

export interface LineState {
  readonly version: 1
  readonly andon: Andon | null
  readonly tasks: Readonly<Record<string, TaskState>>
}

export const EMPTY_LINE: LineState = { version: 1, andon: null, tasks: {} }

export function sha256(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex')
}

function statePath(root: string): string {
  return join(receiptDir(root), 'line.json')
}

export function readLineState(root: string): LineState {
  try {
    return JSON.parse(readFileSync(statePath(root), 'utf8')) as LineState
  } catch {
    return EMPTY_LINE
  }
}

export function writeLineState(root: string, state: LineState, event: object): void {
  const dir = receiptDir(root)
  mkdirSync(dir, { recursive: true })
  const path = statePath(root)
  writeFileSync(`${path}.tmp`, `${JSON.stringify(state, null, 2)}\n`)
  renameSync(`${path}.tmp`, path)
  appendFileSync(
    join(dir, 'line-log.jsonl'),
    `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`,
  )
}

/** Ledger entries made by tools wait here until `pnpm run defects -- --flush` commits them. */
export function pendingLedgerPath(root: string): string {
  return join(receiptDir(root), 'pending-ledger.jsonl')
}

export function appendPendingLedger(root: string, entry: object): void {
  mkdirSync(receiptDir(root), { recursive: true })
  appendFileSync(pendingLedgerPath(root), `${JSON.stringify(entry)}\n`)
}

// ---------------------------------------------------------------------------------------------
// Pure transitions. Each returns the next state or the reason it is refused.

export type Transition =
  | { readonly ok: true; readonly state: LineState }
  | { readonly ok: false; readonly refusal: string }

const refuse = (refusal: string): Transition => ({ ok: false, refusal })

export function describeAndon(andon: Andon): string {
  const at = andon.commit === null ? '' : ` at ${andon.commit.slice(0, 12)}`
  return `The line is stopped${at} since ${andon.pulledAt} (${andon.pulledBy}): ${andon.reason}`
}

export function pullAndon(state: LineState, andon: Andon): Transition {
  if (state.andon !== null) {
    return refuse(`Already stopped. ${describeAndon(state.andon)}`)
  }
  return { ok: true, state: { ...state, andon } }
}

export function clearAndon(
  state: LineState,
  input: { readonly mainGreen: boolean; readonly cause: string; readonly pokaYoke: string },
): Transition {
  if (state.andon === null) {
    return refuse('The line is not stopped.')
  }
  if (!input.mainGreen) {
    return refuse(
      'Main has no passing gate receipt. Run `pnpm run gate:main` on the fixed main first.',
    )
  }
  if (input.cause.trim() === '' || input.pokaYoke.trim() === '') {
    return refuse(
      'Clearing needs --cause (why it happened) and --poka-yoke (the check or brief change that stops it recurring).',
    )
  }
  return { ok: true, state: { ...state, andon: null } }
}

export function emptyTask(): TaskState {
  return { tries: 0, briefIds: [], locked: {}, escalated: false }
}

/**
 * A brief may go out only when the line runs (or the brief is the fix that restarts it), the task
 * has tries left, and the brief is new.
 */
export function recordBrief(
  state: LineState,
  task: string,
  briefId: string,
  locked: Readonly<Record<string, string>>,
  options: { readonly fixesAndon?: boolean | undefined } = {},
): Transition {
  if (state.andon !== null && options.fixesAndon !== true) {
    return refuse(
      `No new work while the line is stopped; only the fix may go out, with --fixes-andon. ${describeAndon(state.andon)}`,
    )
  }
  const current = state.tasks[task] ?? emptyTask()
  if (current.escalated) {
    return refuse(
      `Task ${task} used all ${MAX_TRIES} tries. The spec needs the user, not another try.`,
    )
  }
  if (current.briefIds.includes(briefId)) {
    return refuse(
      `Task ${task} was already sent brief ${briefId}. Change the brief (or add a check) before retrying.`,
    )
  }
  const next: TaskState = { ...current, briefIds: [...current.briefIds, briefId], locked }
  return { ok: true, state: { ...state, tasks: { ...state.tasks, [task]: next } } }
}

/** A reset spends one try; the last one escalates the task to the user. */
export function recordReset(
  state: LineState,
  task: string,
): Transition & { readonly escalated?: boolean } {
  const current = state.tasks[task]
  if (current === undefined) {
    return refuse(
      `Unknown task ${task}: its brief was never recorded with \`pnpm run brief -- --fill --task=${task}\`.`,
    )
  }
  if (current.escalated) {
    return refuse(`Task ${task} is already escalated to the user.`)
  }
  const tries = current.tries + 1
  const escalated = tries >= MAX_TRIES
  const next: TaskState = { ...current, tries, escalated }
  return { ok: true, escalated, state: { ...state, tasks: { ...state.tasks, [task]: next } } }
}
