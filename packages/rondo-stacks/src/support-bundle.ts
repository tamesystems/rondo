import {
  isSensitiveFieldKey,
  REDACTED_VALUE,
  redactDiagnosticValue,
  redactInlineSecrets,
} from '@tamesystems/jde-wire'
import type { EnterpriseUser } from '@tamesystems/rondo-host'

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
}

function summarizeActiveFilters(
  filters: Readonly<Record<string, unknown>> | undefined,
  knownSecrets?: readonly string[],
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
      const redacted = redactDiagnosticValue(val, { knownSecrets })
      return `${key}=${JSON.stringify(redacted)}`
    })
    .join(', ')
}

/** Generates a paste-ready ServiceNow / Jira diagnostic report from the live Stack session. */
export function buildSupportBundle(options: SupportBundleOptions): string {
  const { spec, user, activeCardId, activity, notice, activeFilters, knownSecrets } = options
  const activeCard = spec.cards.find((c) => c.id === activeCardId)
  const ts = options.timestamp ?? new Date().toISOString()
  const scrub = (text: string) => redactInlineSecrets(text, knownSecrets)
  const lines: string[] = [
    `# E1 Stack Support Bundle — ${scrub(spec.meta.title)}`,
    '',
    `- **Captured:** ${scrub(ts)}`,
    `- **Stack ID:** \`${scrub(spec.meta.id)}\` (v${spec.version})`,
    `- **Active Card:** ${scrub(activeCard?.title ?? activeCardId)} (\`${scrub(activeCardId)}\`)`,
    `- **JDE User:** ${user.userId ? scrub(user.userId) : '(unknown)'} · **Environment:** ${user.environment ? scrub(user.environment) : '(unknown)'}`,
    `- **Active Filters:** ${summarizeActiveFilters(activeFilters, knownSecrets)}`,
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
  return `${lines.join('\n')}\n`
}
