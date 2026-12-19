import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve, win32 } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { formatStatus, parseCauses } from './andon.ts'
import { lockedTestPaths } from './check-brief.ts'
import {
  EMPTY_LINE,
  MAX_TRIES,
  clearAndon,
  pullAndon,
  readLineState,
  receiptDir,
  recordBrief,
  recordReset,
  type Andon,
  type LineState,
} from './line-state.ts'
import { parseWorktrees, pokaYokeRefusal, resetRefusal } from './reset-delegate.ts'

const SCRIPTS = resolve(import.meta.dirname)
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const ANDON: Andon = {
  reason: 'main failed its gate at step mutation-changed',
  commit: 'a'.repeat(40),
  pulledBy: 'gate',
  pulledAt: '2026-12-16T00:00:00.000Z',
}

function expectOk(result: ReturnType<typeof pullAndon>): LineState {
  if (!result.ok) {
    throw new Error(result.refusal)
  }
  return result.state
}

describe('andon transitions', () => {
  it('pulls once, refuses new briefs while stopped, and clears only when main is green with a cause and poka-yoke', () => {
    const stopped = expectOk(pullAndon(EMPTY_LINE, ANDON))
    expect(pullAndon(stopped, ANDON).ok).toBe(false)
    const brief = recordBrief(stopped, 'R13-B3', 'abc123abc123', {})
    expect(brief.ok ? '' : brief.refusal).toMatch(/^No new work while the line is stopped/)
    expect(recordBrief(stopped, 'B1-fix', 'def456def456', {}, { fixesAndon: true }).ok).toBe(true)
    const notGreen = clearAndon(stopped, { mainGreen: false, cause: 'not-in-gate', pokaYoke: 'x' })
    expect(notGreen.ok ? '' : notGreen.refusal).toMatch(/^Main has no passing gate receipt/)
    expect(clearAndon(stopped, { mainGreen: true, cause: '', pokaYoke: 'x' }).ok).toBe(false)
    expect(clearAndon(stopped, { mainGreen: true, cause: 'not-in-gate', pokaYoke: '' }).ok).toBe(
      false,
    )
    expect(
      expectOk(clearAndon(stopped, { mainGreen: true, cause: 'not-in-gate', pokaYoke: 'abc' }))
        .andon,
    ).toBeNull()
  })
})

describe('task tries', () => {
  it('refuses a repeated brief, counts resets and escalates after the last try', () => {
    let state = expectOk(recordBrief(EMPTY_LINE, 't', 'brief-1', { 'a.test.ts': 'h' }))
    const repeat = recordBrief(state, 't', 'brief-1', {})
    expect(repeat.ok ? '' : repeat.refusal).toMatch(/already sent brief brief-1/)
    for (let attempt = 1; attempt <= MAX_TRIES; attempt += 1) {
      const reset = recordReset(state, 't')
      state = expectOk(reset)
      expect(reset.ok && reset.escalated).toBe(attempt === MAX_TRIES)
      if (attempt < MAX_TRIES) {
        state = expectOk(recordBrief(state, 't', `brief-${attempt + 1}`, {}))
      }
    }
    const afterEscalation = recordBrief(state, 't', 'brief-9', {})
    expect(afterEscalation.ok ? '' : afterEscalation.refusal).toMatch(/used all 3 tries/)
    expect(recordReset(state, 't').ok).toBe(false)
    expect(recordReset(EMPTY_LINE, 'unknown').ok).toBe(false)
    expect(formatStatus(state)).toBe(
      'Line: RUNNING\n  t: ESCALATED to the user; 3 brief(s); 0 locked test file(s)',
    )
  })
})

describe('reset safety', () => {
  const worktrees = parseWorktrees(
    [
      'worktree /repo\nHEAD 1\nbranch refs/heads/main',
      'worktree /wt/agent\nHEAD 2\nbranch refs/heads/t3/agent',
      'worktree /wt/detached\nHEAD 3\ndetached',
    ].join('\n\n'),
  )

  it('parses worktrees with their branches', () => {
    expect(worktrees).toEqual([
      { path: '/repo', branch: 'main' },
      { path: '/wt/agent', branch: 't3/agent' },
      { path: '/wt/detached', branch: undefined },
    ])
  })

  it('never throws away main or the checkout it runs in', () => {
    expect(resetRefusal('main', worktrees, 'x')).toMatch(/only delegated branches/)
    expect(resetRefusal('', worktrees, 'x')).toMatch(/only delegated branches/)
    expect(resetRefusal('t3/agent', worktrees, 't3/agent')).toMatch(/checked out here/)
    expect(resetRefusal('t3/agent', worktrees, 'main')).toBeUndefined()
  })

  it('needs a changed brief or a real commit as the mistake-proofing', () => {
    const exists = (sha: string): boolean => sha === 'abc'
    expect(pokaYokeRefusal('brief', exists)).toBeUndefined()
    expect(pokaYokeRefusal('abc', exists)).toBeUndefined()
    expect(pokaYokeRefusal('', exists)).toMatch(/needs --poka-yoke/)
    expect(pokaYokeRefusal('nope', exists)).toMatch(/neither/)
  })

  it('accepts only ledger causes', () => {
    expect(parseCauses('silent-fallback, legacy-kept')).toEqual(['silent-fallback', 'legacy-kept'])
    expect(() => parseCauses('typo')).toThrow('Unknown cause "typo"')
  })
})

describe('locked tests in a brief', () => {
  it('reads the paths listed under Locked tests', () => {
    const brief =
      '## Goal\n\nx\n\n## Locked tests\n\n- `a/b.test.ts`\n- c/d.test.tsx\n\n## Out of scope\n\n- y\n'
    expect(lockedTestPaths(brief)).toEqual(['a/b.test.ts', 'c/d.test.tsx'])
    expect(lockedTestPaths('## Goal\n\nx\n')).toEqual([])
  })
})

// ---------------------------------------------------------------------------------------------
// The real commands against a throwaway repository.

function run(dir: string, args: readonly string[]): { status: number; out: string } {
  const result = spawnSync(process.execPath, [join(SCRIPTS, args[0] ?? ''), ...args.slice(1)], {
    cwd: dir,
    encoding: 'utf8',
  })
  return { status: result.status ?? -1, out: `${result.stdout}${result.stderr}` }
}

function gitIn(dir: string, args: readonly string[]): string {
  const result = spawnSync(
    'git',
    ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args],
    { cwd: dir, encoding: 'utf8' },
  )
  if (result.status !== 0) {
    throw new Error(result.stderr)
  }
  return result.stdout.trim()
}

function write(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}

function siblingWorktreePath(
  dir: string,
  attempt: number,
  pathOps: Pick<typeof win32, 'basename' | 'join'> = { basename, join },
): string {
  return pathOps.join(dir, '..', `${pathOps.basename(dir)}-wt${attempt}`)
}

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'line-stop-'))
  tempDirs.push(dir)
  gitIn(dir, ['init', '-q', '-b', 'main'])
  write(dir, 'packages/x/src/thing.acceptance.test.ts', 'expect(thing()).toBe(1)\n')
  gitIn(dir, ['add', '.'])
  gitIn(dir, ['commit', '-qm', 'base'])
  return dir
}

const draft = (goal: string): string => `# T1: ${goal}

## Goal

${goal}

## Acceptance tests

1. Given a thing, when it runs, then it returns 1.

## Locked tests

- packages/x/src/thing.acceptance.test.ts

## Out of scope

- Everything else.

## Files

- packages/x/src/thing.ts

## Report

As in the template.

<!-- standing-rules -->
`

describe('the line, end to end', () => {
  it('derives sibling worktree paths across Windows backslash directories', () => {
    expect(siblingWorktreePath('C:\\Users\\runner\\Temp\\line-stop-abc', 1, win32)).toBe(
      'C:\\Users\\runner\\Temp\\line-stop-abc-wt1',
    )
  })

  it('stops, refuses new work, and restarts only after main is green again', () => {
    const dir = repo()
    write(dir, 'draft.md', draft('Make thing return 1.'))
    expect(run(dir, ['andon.ts']).out).toContain('Line: RUNNING')
    expect(run(dir, ['andon.ts', 'pull']).status).toBe(1)
    expect(run(dir, ['andon.ts', 'pull', '--reason=B1 mutant survives on main']).status).toBe(0)
    const status = run(dir, ['andon.ts'])
    expect(status.status).toBe(1)
    expect(status.out).toContain('Line: STOPPED')
    const brief = run(dir, ['check-brief.ts', '--fill', '--task=T1', 'draft.md'])
    expect(brief.status).toBe(1)
    expect(brief.out).toContain('No new work while the line is stopped')
    const fix = run(dir, ['check-brief.ts', '--fill', '--task=T1', '--fixes-andon', 'draft.md'])
    expect(fix.status).toBe(0)
    expect(Object.keys(readLineState(dir).tasks['T1']?.locked ?? {})).toEqual([
      'packages/x/src/thing.acceptance.test.ts',
    ])

    const clear = ['andon.ts', 'clear', '--cause=not-in-gate', '--poka-yoke=abc123', '--note=x']
    expect(run(dir, clear).out).toContain('Main has no passing gate receipt')
    const main = gitIn(dir, ['rev-parse', 'main'])
    write(
      dir,
      join('.git', 'delegate-gate', `${main}.json`),
      JSON.stringify({ sha: main, passed: true, steps: [] }),
    )
    const cleared = run(dir, clear)
    expect(cleared.out).toContain('Line running again')
    expect(readLineState(dir).andon).toBeNull()
    const pending = readFileSync(join(receiptDir(dir), 'pending-ledger.jsonl'), 'utf8')
    expect(JSON.parse(pending)).toMatchObject({
      result: 'found-on-main',
      causes: ['not-in-gate'],
      caughtBy: 'review',
    })
  })

  it('resets a failed try from the start, demands a changed brief, and escalates after three', () => {
    const dir = repo()
    write(dir, 'draft.md', draft('Make thing return 1.'))
    const first = run(dir, ['check-brief.ts', '--fill', '--task=T1', 'draft.md'])
    expect(first.status).toBe(0)
    expect(Object.keys(readLineState(dir).tasks['T1']?.locked ?? {})).toEqual([
      'packages/x/src/thing.acceptance.test.ts',
    ])
    for (let attempt = 1; attempt <= MAX_TRIES; attempt += 1) {
      const worktree = siblingWorktreePath(dir, attempt)
      tempDirs.push(worktree)
      gitIn(dir, ['worktree', 'add', '-q', '-b', `t3/try${attempt}`, worktree, 'main'])
      const reset = run(dir, [
        'reset-delegate.ts',
        'T1',
        `--branch=t3/try${attempt}`,
        '--cause=silent-fallback',
        '--caught-by=review',
        '--poka-yoke=brief',
        '--note=swallowed a save error',
      ])
      expect(reset.status).toBe(0)
      expect(existsSync(worktree)).toBe(false)
      expect(gitIn(dir, ['branch', '--list', `t3/try${attempt}`])).toBe('')
      const same = run(dir, ['check-brief.ts', '--fill', '--task=T1', 'draft.md'])
      expect(same.status).toBe(1)
      if (attempt < MAX_TRIES) {
        expect(same.out).toContain('already sent brief')
        write(dir, 'draft.md', draft(`Make thing return 1 (try ${attempt + 1}).`))
        expect(run(dir, ['check-brief.ts', '--fill', '--task=T1', 'draft.md']).status).toBe(0)
      } else {
        expect(reset.out).toContain('escalated')
        expect(same.out).toContain('used all 3 tries')
      }
    }
    expect(
      run(dir, [
        'reset-delegate.ts',
        'T1',
        '--branch=main',
        '--cause=lint',
        '--caught-by=gate',
        '--poka-yoke=brief',
      ]).out,
    ).toContain('only delegated branches')
  })
})
