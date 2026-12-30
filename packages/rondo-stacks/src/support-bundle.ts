import { isSensitiveFieldKey, REDACTED_VALUE } from '@tamesystems/jde-wire'
import type { EnterpriseUser } from '@tamesystems/rondo-host'

import {
  createSecretBox,
  serializeSafe,
  type SecretBox,
  type SerializeSafeOptions,
} from './secret-box.ts'
import type { StackInvariantVerdict } from './stack-invariants.ts'
import type { StackSpec } from './spec.ts'
import type { ActivityLogEntry, ExecutionNotice } from './stack-session.ts'

// Builds a sanitized, credential-free Markdown diagnostic bundle for JD Edwards IT / CNC support tickets.

export interface SupportBundleOptions {
  readonly spec: StackSpec
  readonly user: EnterpriseUser
  readonly activeCardId: string
  readonly activity: readonly ActivityLogEntry[]
  readonly notice?: ExecutionNotice | undefined
  readonly activeFilters?: Readonly<Record<string, unknown>> | undefined
  readonly timestamp?: string | undefined
  /** Optional active session secrets to sweep verbatim from every rendered field. */
  readonly knownSecrets?: readonly string[] | undefined
  /** Optional boxed session secrets (IFC SecretBox) swept verbatim during bundle generation. */
  readonly boxedSecrets?: readonly SecretBox[] | undefined
  /** Optional runtime invariant monitor verdicts; reasons and offending state are redacted. */
  readonly invariants?: readonly StackInvariantVerdict[] | undefined
}

/** Collects sensitive-keyed string values from runtime state into opaque `SecretBox`es for sweeping. */
export function collectRuntimeSecretBoxes(
  state: Readonly<Record<string, unknown>> | undefined,
): readonly SecretBox[] {
  if (state === undefined) {
    return []
  }
  const boxes: SecretBox[] = []
  const visit = (value: unknown, depth: number): void => {
    if (depth > 6 || value === null || typeof value !== 'object') {
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item, depth + 1)
      }
      return
    }
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveFieldKey(key) && typeof nested === 'string' && nested.trim().length >= 6) {
        boxes.push(createSecretBox(nested.trim(), key))
      } else {
        visit(nested, depth + 1)
      }
    }
  }
  visit(state, 0)
  return boxes
}

function summarizeActiveFilters(
  filters: Readonly<Record<string, unknown>> | undefined,
  safeOpts: SerializeSafeOptions,
): string {
  if (filters === undefined) {
    return 'None'
  }
  const pairs = Object.entries(filters).filter(([, val]) => {
    if (val === undefined || val === null || val === '') {
      return false
    }
    if (typeof val === 'object' && !Array.isArray(val)) {
      return Object.values(val as Record<string, unknown>).some(
        (inner) => typeof inner === 'string' && inner.trim() !== '',
      )
    }
    return true
  })
  if (pairs.length === 0) {
    return 'None'
  }
  return pairs
    .map(([key, val]) => {
      if (isSensitiveFieldKey(key)) {
        return `${key}=${JSON.stringify(REDACTED_VALUE)}`
      }
      const redacted = serializeSafe(val, safeOpts)
      return `${key}=${JSON.stringify(redacted)}`
    })
    .join(', ')
}

function invariantLabel(verdict: StackInvariantVerdict): string {
  if (verdict.ok) {
    return 'HOLDS'
  }
  return (verdict.triggers ?? 0) > 0 ? 'VIOLATED' : 'VACUOUS'
}

function renderInvariantLines(
  verdicts: readonly StackInvariantVerdict[] | undefined,
  safeOpts: SerializeSafeOptions,
): string[] {
  if (verdicts === undefined) {
    return []
  }
  const scrub = (text: string) => String(serializeSafe(text, safeOpts))
  return [
    '',
    `## Invariant Monitor (${verdicts.length})`,
    ...verdicts.map((verdict) => {
      const at = verdict.atStep === undefined ? '' : ` at step ${verdict.atStep}`
      const detail = verdict.ok ? '' : ` — ${scrub(verdict.reason ?? '')}`
      const state =
        verdict.state === undefined
          ? ''
          : ` · state ${scrub(JSON.stringify(serializeSafe(verdict.state, safeOpts)))}`
      return `- **${invariantLabel(verdict)}** \`${scrub(verdict.name)}\`${at} (${verdict.triggers ?? 0} trigger(s))${detail}${state}`
    }),
  ]
}

/** Generates a paste-ready ServiceNow / Jira diagnostic report from the live Stack session. */
export function buildSupportBundle(options: SupportBundleOptions): string {
  const { spec, user, activeCardId, activity, notice, activeFilters } = options
  const safeOpts: SerializeSafeOptions = {
    knownSecrets: options.knownSecrets,
    boxedSecrets: options.boxedSecrets,
  }
  const activeCard = spec.cards.find((c) => c.id === activeCardId)
  const ts = options.timestamp ?? new Date().toISOString()
  const scrub = (text: string) => String(serializeSafe(text, safeOpts))
  const lines: string[] = [
    `# E1 Stack Support Bundle — ${scrub(spec.meta.title)}`,
    '',
    `- **Captured:** ${scrub(ts)}`,
    `- **Stack ID:** \`${scrub(spec.meta.id)}\` (v${spec.version})`,
    `- **Active Card:** ${scrub(activeCard?.title ?? activeCardId)} (\`${scrub(activeCardId)}\`)`,
    `- **JDE User:** ${user.userId ? scrub(user.userId) : '(unknown)'} · **Environment:** ${user.environment ? scrub(user.environment) : '(unknown)'}`,
    `- **Active Filters:** ${summarizeActiveFilters(activeFilters, safeOpts)}`,
  ]
  if (notice !== undefined) {
    lines.push(
      `- **Last Notice (${notice.status.toUpperCase()}):** ${scrub(notice.headline)} — ${scrub(notice.guidance)}`,
    )
    if (notice.technicalDetail !== undefined) {
      lines.push(`- **Technical Detail:** ${scrub(notice.technicalDetail)}`)
    }
  }
  lines.push('', `## Recent JD Edwards Calls (${Math.min(activity.length, 15)})`)
  if (activity.length === 0) {
    lines.push('_No AIS calls recorded in this session._')
  } else {
    for (const entry of activity.slice(0, 15)) {
      lines.push(
        `- \`[${scrub(entry.timestamp)}]\` **${entry.status.toUpperCase()}** \`${scrub(entry.orchestration)}\` (${entry.durationMs}ms) — ${scrub(entry.inputsSummary)} · ${scrub(entry.message)}`,
      )
    }
  }
  lines.push(...renderInvariantLines(options.invariants, safeOpts))
  return `${lines.join('\n')}\n`
}
