import {
  diffOrchestrationDocuments,
  getStepKindSpec,
  lintOrchestrationDocument,
  walkOrchestrationSteps,
  type OrchestrationDiffEntry,
  type OrchestrationDocument,
  type OrchestrationLintIssue,
} from './graph-ir.ts'
import { stackKind } from './impact-map.ts'
import type { StackOrchestrationUsage } from './impact.ts'
import type { StudioReadClient } from './studio-client.ts'
import {
  findComponentDescriptor,
  formatLifecycleLabel,
  type UdoDependencyRef,
  type UdoLifecycleState,
} from './udo-catalog.ts'

// UDO import dry-run diff preview and EnterpriseOne OMW promotion handoff generator (Phase O-3).
// Approvals and cross-environment promotion stay anchored in EnterpriseOne OMW; this module
// prepares lossless pre-import overwrite previews and CNC/OMW approval checklists.

export type UdoImportAction = 'create' | 'overwrite' | 'unchanged' | 'blocked_lifecycle'

export interface UdoImportPreviewItem {
  readonly omwObjectName: string
  readonly name: string
  readonly action: UdoImportAction
  readonly existingLifecycle?: UdoLifecycleState | undefined
  readonly reason: string
  readonly diffs: readonly OrchestrationDiffEntry[]
}

export interface UdoImportPreviewReport {
  readonly items: readonly UdoImportPreviewItem[]
  readonly hasBlockedItems: boolean
  readonly createCount: number
  readonly overwriteCount: number
  readonly unchangedCount: number
  readonly blockedCount: number
}

const BLOCKED_OVERWRITE_LIFECYCLES: ReadonlySet<UdoLifecycleState> = new Set([
  'reserved',
  'pendingApproval',
])

/** Compares staged import UDOs against current environment UDOs before committing overwrite. */
export function previewUdoImportDiff(
  stagedDocs: readonly OrchestrationDocument[],
  existingDocs: readonly OrchestrationDocument[],
): UdoImportPreviewReport {
  const existingById = new Map(existingDocs.map((d) => [d.omwObjectName, d]))
  const items: UdoImportPreviewItem[] = []
  let createCount = 0
  let overwriteCount = 0
  let unchangedCount = 0
  let blockedCount = 0

  for (const staged of stagedDocs) {
    const existing = existingById.get(staged.omwObjectName)
    if (!existing) {
      createCount += 1
      items.push({
        omwObjectName: staged.omwObjectName,
        name: staged.name,
        action: 'create',
        reason: 'New UDO object — will be created as Personal.',
        diffs: [],
      })
      continue
    }
    const diffs = diffOrchestrationDocuments(existing, staged)
    if (diffs.length === 0) {
      unchangedCount += 1
      items.push({
        omwObjectName: staged.omwObjectName,
        name: staged.name,
        action: 'unchanged',
        existingLifecycle: existing.lifecycle,
        reason: 'Matches existing environment definition with zero structural changes.',
        diffs: [],
      })
      continue
    }
    if (BLOCKED_OVERWRITE_LIFECYCLES.has(existing.lifecycle)) {
      blockedCount += 1
      items.push({
        omwObjectName: staged.omwObjectName,
        name: staged.name,
        action: 'blocked_lifecycle',
        existingLifecycle: existing.lifecycle,
        reason: `Overwrite blocked: existing UDO is currently "${existing.lifecycle}". Unreserve or resolve OMW approval first.`,
        diffs,
      })
      continue
    }
    overwriteCount += 1
    items.push({
      omwObjectName: staged.omwObjectName,
      name: staged.name,
      action: 'overwrite',
      existingLifecycle: existing.lifecycle,
      reason: `Will overwrite existing "${existing.lifecycle}" UDO (${diffs.length} change(s)).`,
      diffs,
    })
  }

  return {
    items,
    hasBlockedItems: blockedCount > 0,
    createCount,
    overwriteCount,
    unchangedCount,
    blockedCount,
  }
}

export interface OmwDependencyCheckItem {
  readonly omwObjectName: string
  readonly name: string
  readonly udoType: string
  readonly lifecycle: UdoLifecycleState
  readonly requiresJointApproval: boolean
}

/** `confirm` is a check only a person can make in EnterpriseOne; it never counts as ready. */
export interface OmwApprovalCheck {
  readonly label: string
  readonly status: 'pass' | 'action' | 'confirm'
  readonly detail: string
  /** The open issues behind an `action`, one per line. */
  readonly items: readonly string[]
}

export interface OmwPromotionChecklist {
  readonly omwObjectName: string
  readonly name: string
  readonly sourceEnvironment: string
  readonly targetEnvironment: string
  readonly omwProject: string
  readonly sourceFingerprint: string
  readonly changeSummary: readonly string[]
  readonly dependencies: readonly OmwDependencyCheckItem[]
  readonly impactedStacks: readonly StackOrchestrationUsage[]
  readonly lintErrors: readonly OrchestrationLintIssue[]
  readonly lintWarnings: readonly OrchestrationLintIssue[]
  readonly approvalChecks: readonly OmwApprovalCheck[]
  /** False while any approval check needs action, including a sample source. */
  readonly readyForOmwSubmission: boolean
  readonly markdownSummary: string
}

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`

function approvalCheck(
  label: string,
  action: string | false,
  pass: string,
  items: readonly string[] = [],
): OmwApprovalCheck {
  return action === false
    ? { label, status: 'pass', detail: pass, items: [] }
    : { label, status: 'action', detail: action, items }
}

function buildApprovalChecks(input: {
  readonly sourceEnvironment: string
  readonly sourceMode: StudioReadClient['mode']
  readonly targetEnvironment: string
  readonly usages: readonly StackOrchestrationUsage[]
  readonly lintErrors: readonly OrchestrationLintIssue[]
  readonly lintWarnings: readonly OrchestrationLintIssue[]
  readonly canvasAttention: readonly string[]
  readonly unshared: number
}): readonly OmwApprovalCheck[] {
  const { usages, lintErrors, lintWarnings, canvasAttention, unshared } = input
  const drifted = usages.filter((u) => u.driftWarnings.length > 0)
  const open = [
    ...(lintErrors.length > 0 ? [plural(lintErrors.length, 'open error')] : []),
    ...(lintWarnings.length > 0 ? [plural(lintWarnings.length, 'open warning')] : []),
    ...(canvasAttention.length > 0 ? [plural(canvasAttention.length, 'open flow issue')] : []),
  ]
  return [
    approvalCheck(
      'Source data',
      input.sourceMode === 'offline' &&
        'Sample data is not promotion evidence. Connect to EnterpriseOne and open this checklist again',
      `Read from ${input.sourceEnvironment}`,
    ),
    approvalCheck('Validation', open.length > 0 && open.join(', '), 'No open errors or warnings', [
      ...[...lintErrors, ...lintWarnings].map((issue) => issue.message),
      ...canvasAttention,
    ]),
    approvalCheck(
      'Rondo app contracts',
      drifted.length > 0 && `${plural(drifted.length, 'app')} with contract drift`,
      usages.length > 0 ? 'Contract matches in every app' : 'No Rondo apps use this UDO',
      drifted.map((u) => `${u.stackTitle}: ${u.driftWarnings.join('; ')}`),
    ),
    {
      label: 'Dependent UDOs',
      status: unshared > 0 ? 'confirm' : 'pass',
      detail: unshared > 0 ? `${unshared} not shared. Approve in the same project` : 'All shared',
      items: [],
    },
    {
      label: 'UDO View Security (F00950W)',
      status: 'confirm',
      detail: `Confirm users and roles can view this UDO and its dependent UDOs in ${input.targetEnvironment}`,
      items: [],
    },
  ]
}

function deriveForwardStepDeps(draft: OrchestrationDocument): readonly UdoDependencyRef[] {
  const out: UdoDependencyRef[] = []
  const seen = new Set<string>()
  walkOrchestrationSteps(draft.steps, (step) => {
    const id = step.udoName?.trim() ?? ''
    if (id === '' || seen.has(id)) {
      return
    }
    const spec = getStepKindSpec(step.type)
    if (!spec?.componentId) {
      return
    }
    const desc = findComponentDescriptor(spec.componentId)
    seen.add(id)
    out.push({
      direction: 'uses',
      omwObjectName: id,
      name: step.name || id,
      udoType: desc.udoType,
      ...(desc.udoSubtype ? { udoSubtype: desc.udoSubtype } : {}),
    })
  })
  return out
}

export function buildOmwPromotionChecklist(options: {
  readonly draft: OrchestrationDocument
  readonly original: OrchestrationDocument
  readonly dependencies: readonly UdoDependencyRef[]
  readonly usages: readonly StackOrchestrationUsage[]
  /** What the flow canvas marks on a step card or End, one line each, so Validation never passes over it. */
  readonly canvasAttention: readonly string[]
  readonly sourceEnvironment: string
  /** An offline source holds sample data, which is never promotion evidence. */
  readonly sourceMode: StudioReadClient['mode']
  readonly targetEnvironment: string
  readonly omwProject?: string | undefined
}): OmwPromotionChecklist {
  const { draft, original, dependencies, usages, sourceEnvironment, targetEnvironment } = options
  const omwProject = options.omwProject?.trim() || `PRJ_${draft.productCode}_ORCH`
  const diffs = diffOrchestrationDocuments(original, draft)
  const lintIssues = lintOrchestrationDocument(draft, dependencies)
  const lintErrors = lintIssues.filter((i) => i.severity === 'error')
  const lintWarnings = lintIssues.filter((i) => i.severity === 'warning')
  const explicitUses = dependencies.filter((d) => d.direction === 'uses')
  const isReverseOnly =
    explicitUses.length === 0 && dependencies.some((d) => d.direction === 'usedBy')
  // Live Studio dependency reads may return reverse-only `usedBy` rows; fall back to forward step refs.
  const effectiveUses = isReverseOnly ? deriveForwardStepDeps(draft) : explicitUses
  const depItems: OmwDependencyCheckItem[] = effectiveUses.map((d) => {
    const lc = d.lifecycle ?? 'unknown'
    return {
      omwObjectName: d.omwObjectName,
      name: d.name,
      udoType: d.udoSubtype ? `${d.udoType}/${d.udoSubtype}` : d.udoType,
      lifecycle: lc,
      requiresJointApproval: lc !== 'shared',
    }
  })
  const changeSummary =
    diffs.length > 0 ? diffs.map((d) => d.summary) : ['No local metadata changes vs snapshot.']
  const approvalChecks = buildApprovalChecks({
    ...options,
    lintErrors,
    lintWarnings,
    unshared: depItems.filter((d) => d.requiresJointApproval).length,
  })
  const readyForOmwSubmission = approvalChecks.every((c) => c.status !== 'action')

  const lines: string[] = [
    `# OMW Promotion Checklist — ${draft.name} (${draft.omwObjectName})`,
    '',
    `- **Route:** \`${sourceEnvironment}\` → \`${targetEnvironment}\``,
    `- **OMW Project:** \`${omwProject}\``,
    `- **Snapshot:** \`${draft.sourceFingerprint}\``,
    `- **Ready for approval:** ${readyForOmwSubmission ? 'YES' : 'ACTION NEEDED'}`,
    '',
    '## Approval checks',
    ...approvalChecks.flatMap((c) => [
      `- [${c.status === 'pass' ? 'x' : ' '}] **${c.label}** — ${c.detail}`,
      ...c.items.map((item) => `  - ${item}`),
    ]),
    '',
    '## Changes',
    ...changeSummary.map((c) => `- ${c}`),
    '',
    `## Dependent UDOs (${depItems.length})`,
    ...(depItems.length === 0
      ? ['- None']
      : depItems.map(
          (d) =>
            `- [${d.requiresJointApproval ? ' ' : 'x'}] \`${d.omwObjectName}\` (${d.name} · ${d.udoType}) — ${formatLifecycleLabel(d.lifecycle)}${d.requiresJointApproval ? ' **(must approve in same OMW project)**' : ''}`,
        )),
    '',
    `## Impacted Rondo apps (${usages.length})`,
    ...(usages.length === 0
      ? ['- None']
      : usages.map(
          (u) =>
            `- **${u.stackTitle}** (\`${u.stackId}\`, ${stackKind(u.targets)}) — ${u.driftWarnings.length > 0 ? `Contract drift: ${u.driftWarnings.join('; ')}` : 'Contract matches'}`,
        )),
  ]

  return {
    omwObjectName: draft.omwObjectName,
    name: draft.name,
    sourceEnvironment,
    targetEnvironment,
    omwProject,
    sourceFingerprint: draft.sourceFingerprint,
    changeSummary,
    dependencies: depItems,
    impactedStacks: usages,
    lintErrors,
    lintWarnings,
    approvalChecks,
    readyForOmwSubmission,
    markdownSummary: lines.join('\n'),
  }
}
