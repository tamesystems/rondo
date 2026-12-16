import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { git } from './line-state.ts'

// Decides who must look at a merge (.agents/delegation/risk-policy.json), in three tiers:
//   auto    a passing gate receipt is enough;
//   review  the orchestrator reads the diff and records what it checked;
//   user    the user approves, asked in plain language.
// The most critical areas (signing, login, approvals, publishing, the gate rules, deploys,
// dependencies) and any waiver of an evidence or safety check go to the user. Asking the user about
// every merge turns approval into a rubber stamp; asking about the critical ones keeps it real.
//
//   pnpm run tier -- <commit-or-branch>     prints the tier and, for user, the question to ask

export type Tier = 'auto' | 'review' | 'user'

export interface RiskArea {
  readonly needs: 'review' | 'user'
  readonly reason: string
  readonly paths: readonly string[]
}

export interface RiskPolicy {
  readonly areas: readonly RiskArea[]
  readonly userAllowances: readonly string[]
}

export interface TierDecision {
  readonly tier: Tier
  readonly reasons: readonly string[]
  /** The areas (or `allowance:<rule>`) behind the tier, for scoring the policy. */
  readonly groups?: readonly string[] | undefined
}

/** Converts a glob (`**` any depth, `*` within one segment) to an anchored RegExp. */
export function globToRegExp(glob: string): RegExp {
  let pattern = ''
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index] ?? ''
    if (char === '*' && glob[index + 1] === '*') {
      const slash = glob[index + 2] === '/'
      pattern += slash ? '(?:.*/)?' : '.*'
      index += slash ? 2 : 1
    } else if (char === '*') {
      pattern += '[^/]*'
    } else {
      pattern += /[.+?^${}()|[\]\\]/.test(char) ? `\\${char}` : char
    }
  }
  return new RegExp(`^${pattern}$`)
}

const RANK: Readonly<Record<Tier, number>> = { auto: 0, review: 1, user: 2 }

export function classifyChange(
  policy: RiskPolicy,
  files: readonly string[],
  allowances: readonly string[],
): TierDecision {
  let tier: Tier = 'auto'
  const reasons: string[] = []
  const groups: string[] = []
  const raise = (needs: Tier, reason: string, group: string): void => {
    tier = RANK[needs] > RANK[tier] ? needs : tier
    reasons.push(reason)
    groups.push(group)
  }
  for (const area of policy.areas) {
    const patterns = area.paths.map(globToRegExp)
    const hits = files.filter((file) => patterns.some((pattern) => pattern.test(file)))
    if (hits.length > 0) {
      const more = hits.length > 1 ? ` and ${hits.length - 1} more` : ''
      raise(area.needs, `${area.reason} (${hits[0] ?? ''}${more})`, area.reason)
    }
  }
  for (const allowance of allowances) {
    const rule = allowance.split('@')[0] ?? ''
    if (policy.userAllowances.includes(rule)) {
      raise(
        'user',
        `the orchestrator waived the "${rule}" check (${allowance})`,
        `allowance:${rule}`,
      )
    }
  }
  return tier === 'auto' ? { tier, reasons: [] } : { tier, reasons, groups }
}

/** The plain-language question for the user: what it is, what is risky about it, what passed. */
export function approvalQuestion(input: {
  readonly subjects: readonly string[]
  readonly decision: TierDecision
  readonly gatePassed: boolean
}): string {
  const what =
    input.subjects.length === 1
      ? `"${input.subjects[0] ?? ''}"`
      : `${input.subjects.length} commits, starting with "${input.subjects[0] ?? ''}"`
  const risk = input.decision.reasons.map((reason) => `  - ${reason}`).join('\n')
  const gate = input.gatePassed
    ? 'All automatic checks passed.'
    : 'The automatic checks have NOT passed yet.'
  return `Merge ${what}?\nIt needs your OK because it changes:\n${risk}\n${gate} (merge / leave)`
}

export function describeTier(
  decision: TierDecision,
  subjects: readonly string[],
  gatePassed: boolean,
): string {
  if (decision.tier === 'auto') {
    return 'Tier: auto. Merges on a passing gate receipt; no one else needs to look.'
  }
  if (decision.tier === 'review') {
    return `Tier: review. The orchestrator must read the diff and merge with --reviewed="<what it checked>", because it changes:\n${decision.reasons.map((reason) => `  - ${reason}`).join('\n')}`
  }
  return `Tier: user. Ask the user exactly this, then merge with --approved="<their words>":\n\n${approvalQuestion({ subjects, decision, gatePassed })}`
}

export function readPolicy(root: string): RiskPolicy {
  return JSON.parse(
    readFileSync(join(root, '.agents', 'delegation', 'risk-policy.json'), 'utf8'),
  ) as RiskPolicy
}

export function changedFiles(root: string, from: string, to: string): readonly string[] {
  const names = git(root, ['diff', '--name-only', '--find-renames', from, to, '--'])
  if (names === undefined) {
    // An unreadable diff must never classify as "no changes", which would be auto.
    throw new Error(`Cannot diff ${from}..${to}: name one commit or branch.`)
  }
  return names.split('\n').filter((line) => line !== '')
}

export function commitSubjects(root: string, from: string, to: string): readonly string[] {
  return (git(root, ['log', '--reverse', '--format=%s', `${from}..${to}`]) ?? '')
    .split('\n')
    .filter((line) => line !== '')
}

if (import.meta.main) {
  const root = resolve('.')
  const name = process.argv.slice(2).find((arg) => !arg.startsWith('--')) ?? 'HEAD'
  const target = git(root, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`])?.trim()
  const base = target === undefined ? undefined : git(root, ['merge-base', 'main', target])?.trim()
  if (target === undefined || base === undefined) {
    throw new Error(`${name} is not a commit with history in common with main.`)
  }
  const decision = classifyChange(readPolicy(root), changedFiles(root, base, target), [])
  process.stdout.write(`${describeTier(decision, commitSubjects(root, base, target), false)}\n`)
}
