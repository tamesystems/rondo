import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { readReceipt, type GateReceipt } from './delegate-gate.ts'
import { describeAndon, git, readLineState, receiptDir, type Andon } from './line-state.ts'
import {
  approvalQuestion,
  changedFiles,
  classifyChange,
  commitSubjects,
  describeTier,
  readPolicy,
  type Tier,
  type TierDecision,
} from './risk-tier.ts'

// Fast-forwards the current branch (normally main) to a gated commit. Refuses unless:
//   - the exact commit has a passing `pnpm run gate:delegate` receipt;
//   - the merge is a fast-forward, so what lands is exactly what was gated (combine several
//     branches on one chain branch, gate the chain, then merge it);
//   - the change's tier (scripts/risk-tier.ts) is met: `user` needs the user's words quoted with
//     --approved, `review` needs the orchestrator's note of what it checked with --reviewed, and
//     `auto` needs nothing beyond the receipt. Approving everything turns approval into a rubber
//     stamp. Pushing to origin is always the user's call;
//   - the line is running. While the andon is pulled only the fix may land, marked --fixes-andon.
// Every merge is appended to <git-common-dir>/delegate-gate/merges.jsonl.
//
// Usage: pnpm run merge:gated -- <commit-or-branch> [--reviewed="..."] [--approved="<the user's words>"]
//        pnpm run merge:gated -- <commit-or-branch> --explain   (tier and the question to ask)

export type MergeRefusal =
  | { readonly kind: 'line-stopped'; readonly andon: Andon }
  | { readonly kind: 'no-approval'; readonly question: string }
  | { readonly kind: 'no-review'; readonly reasons: readonly string[] }
  | { readonly kind: 'dirty' }
  | { readonly kind: 'no-receipt'; readonly sha: string }
  | { readonly kind: 'gate-failed'; readonly receipt: GateReceipt }
  | { readonly kind: 'not-fast-forward'; readonly head: string; readonly sha: string }

export interface MergeCheckInput {
  readonly approved: string
  readonly reviewed?: string | undefined
  readonly clean: boolean
  readonly sha: string
  readonly receipt: GateReceipt | undefined
  readonly fastForward: boolean
  readonly head: string
  readonly andon?: Andon | null | undefined
  readonly fixesAndon?: boolean | undefined
  /** Missing means unknown risk, which needs the user. */
  readonly tier?: TierDecision | undefined
  readonly question?: string | undefined
}

function signOffRefusal(input: MergeCheckInput): MergeRefusal | undefined {
  const tier = input.tier?.tier ?? 'user'
  const approved = input.approved.trim() !== ''
  if (tier === 'user' && !approved) {
    return { kind: 'no-approval', question: input.question ?? '' }
  }
  if (tier === 'review' && !approved && (input.reviewed ?? '').trim() === '') {
    return { kind: 'no-review', reasons: input.tier?.reasons ?? [] }
  }
  return undefined
}

export function checkMerge(input: MergeCheckInput): MergeRefusal | undefined {
  if (input.andon != null && input.fixesAndon !== true) {
    return { kind: 'line-stopped', andon: input.andon }
  }
  const signOff = signOffRefusal(input)
  if (signOff !== undefined) {
    return signOff
  }
  if (!input.clean) {
    return { kind: 'dirty' }
  }
  if (input.receipt === undefined || input.receipt.sha !== input.sha) {
    return { kind: 'no-receipt', sha: input.sha }
  }
  if (!input.receipt.passed) {
    return { kind: 'gate-failed', receipt: input.receipt }
  }
  if (!input.fastForward) {
    return { kind: 'not-fast-forward', head: input.head, sha: input.sha }
  }
  return undefined
}

export function describeRefusal(refusal: MergeRefusal): string {
  switch (refusal.kind) {
    case 'line-stopped':
      return `Refused: ${describeAndon(refusal.andon)}. Only the fix may land: merge it with --fixes-andon, then \`pnpm run gate:main\` and \`pnpm run andon -- clear\`.`
    case 'no-approval':
      return `Refused: this change is high-risk and needs the user's yes. Ask them exactly this, then pass --approved="<their words>":\n\n${refusal.question}`
    case 'no-review':
      return `Refused: read the diff first, then merge with --reviewed="<what you checked>". It changes:\n${refusal.reasons.map((reason) => `  - ${reason}`).join('\n')}`
    case 'dirty':
      return 'Refused: this checkout has uncommitted changes.'
    case 'no-receipt':
      return `Refused: ${refusal.sha.slice(0, 12)} has no gate receipt. Run \`pnpm run gate:delegate\` on that exact commit first.`
    case 'gate-failed': {
      const failed =
        refusal.receipt.steps.find((step) => step.status === 'failed')?.id ?? 'checkout changed'
      return `Refused: the gate failed for ${refusal.receipt.sha.slice(0, 12)} (${failed}).`
    }
    case 'not-fast-forward':
      return `Refused: ${refusal.sha.slice(0, 12)} does not contain ${refusal.head.slice(0, 12)}. Rebase it onto the current branch, re-gate, then merge.`
  }
}

function resolveTarget(root: string, args: readonly string[]): { target: string; sha: string } {
  const target = args.find((arg) => !arg.startsWith('--'))
  if (target === undefined) {
    throw new Error(
      'Usage: pnpm run merge:gated -- <commit-or-branch> --approved="<the user\'s words>"',
    )
  }
  const sha = git(root, ['rev-parse', '--verify', `${target}^{commit}`])?.trim() ?? ''
  if (sha === '') {
    throw new Error(`Unknown commit ${target}`)
  }
  return { target, sha }
}

function recordMerge(root: string, entry: Readonly<Record<string, string>>): void {
  mkdirSync(receiptDir(root), { recursive: true })
  appendFileSync(join(receiptDir(root), 'merges.jsonl'), `${JSON.stringify(entry)}\n`)
}

function flag(args: readonly string[], name: string): string | undefined {
  return args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
}

function approvalNote(tier: Tier, approved: string, reviewed: string | undefined): string {
  if (approved !== '') {
    return approved
  }
  return tier === 'review' ? `reviewed: ${reviewed ?? ''}` : 'auto: gate passed'
}

interface MergeContext {
  readonly head: string
  readonly sha: string
  readonly target: string
  readonly tier: TierDecision
  readonly subjects: readonly string[]
  readonly receipt: GateReceipt | undefined
}

function mergeContext(root: string, args: readonly string[]): MergeContext {
  const { target, sha } = resolveTarget(root, args)
  const head = git(root, ['rev-parse', 'HEAD'])?.trim() ?? ''
  const receipt = readReceipt(root, sha)
  return {
    head,
    sha,
    target,
    receipt,
    subjects: commitSubjects(root, head, sha),
    tier: classifyChange(
      readPolicy(root),
      changedFiles(root, head, sha),
      receipt?.allowances ?? [],
    ),
  }
}

function main(): void {
  const root = resolve('.')
  const args = process.argv.slice(2)
  const { head, sha, target, tier, subjects, receipt } = mergeContext(root, args)
  const gatePassed = receipt?.passed === true
  if (args.includes('--explain')) {
    process.stdout.write(`${describeTier(tier, subjects, gatePassed)}\n`)
    return
  }
  const approved = flag(args, 'approved') ?? ''
  const reviewed = flag(args, 'reviewed')
  const refusal = checkMerge({
    tier,
    question: approvalQuestion({ subjects, decision: tier, gatePassed }),
    reviewed,
    approved,
    clean: git(root, ['status', '--porcelain', '--untracked-files=no'])?.trim() === '',
    sha,
    receipt,
    fastForward:
      spawnSync('git', ['merge-base', '--is-ancestor', head, sha], { cwd: root }).status === 0,
    head,
    andon: readLineState(root).andon,
    fixesAndon: args.includes('--fixes-andon'),
  })
  if (refusal !== undefined) {
    process.stderr.write(`${describeRefusal(refusal)}\n`)
    process.exit(1)
  }
  const merge = spawnSync('git', ['merge', '--ff-only', sha], { cwd: root, stdio: 'inherit' })
  if (merge.status !== 0) {
    process.exit(merge.status ?? 1)
  }
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])?.trim() ?? 'HEAD'
  const approval = approvalNote(tier.tier, approved, reviewed)
  recordMerge(root, {
    at: new Date().toISOString(),
    branch,
    from: head,
    to: sha,
    target,
    tier: tier.tier,
    approved: approval,
  })
  process.stdout.write(
    `Fast-forwarded ${branch} to ${sha.slice(0, 12)} (${tier.tier}: ${approval}).\n`,
  )
}

if (import.meta.main) {
  main()
}
