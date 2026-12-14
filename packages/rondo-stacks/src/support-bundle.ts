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
}

function summarizeActiveFilters(filters: Readonly<Record<string, unknown>> | undefined): string {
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
  return pairs.map(([key, val]) => `${key}=${JSON.stringify(val)}`).join(', ')
}

/** Generates a paste-ready ServiceNow / Jira diagnostic report from the live Stack session. */
export function buildSupportBundle(options: SupportBundleOptions): string {
  const { spec, user, activeCardId, activity, notice, activeFilters } = options
  const activeCard = spec.cards.find((c) => c.id === activeCardId)
  const ts = options.timestamp ?? new Date().toISOString()
  const lines: string[] = [
    `# E1 Stack Support Bundle — ${spec.meta.title}`,
    '',
    `- **Captured:** ${ts}`,
    `- **Stack ID:** \`${spec.meta.id}\` (v${spec.version})`,
    `- **Active Card:** ${activeCard?.title ?? activeCardId} (\`${activeCardId}\`)`,
    `- **JDE User:** ${user.userId || '(unknown)'} · **Environment:** ${user.environment ?? '(unknown)'}`,
    `- **Active Filters:** ${summarizeActiveFilters(activeFilters)}`,
  ]
  if (notice !== undefined) {
    lines.push(
      `- **Last Notice (${notice.status.toUpperCase()}):** ${notice.headline} — ${notice.guidance}`,
    )
    if (notice.technicalDetail !== undefined) {
      lines.push(`- **Technical Detail:** ${notice.technicalDetail}`)
    }
  }
  lines.push('', `## Recent JD Edwards Calls (${Math.min(activity.length, 15)})`)
  if (activity.length === 0) {
    lines.push('_No AIS calls recorded in this session._')
  } else {
    for (const entry of activity.slice(0, 15)) {
      lines.push(
        `- \`[${entry.timestamp}]\` **${entry.status.toUpperCase()}** \`${entry.orchestration}\` (${entry.durationMs}ms) — ${entry.inputsSummary} · ${entry.message}`,
      )
    }
  }
  return `${lines.join('\n')}\n`
}
