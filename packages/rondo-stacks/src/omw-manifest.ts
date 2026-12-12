import { collectSpecReferencedRoles } from './jde-roles.ts'
import { hasLintErrors, lintStackSpec } from './lint.ts'
import type { StackSpec } from './spec.ts'

// Deterministic PR-ready Git & JD Edwards OMW Transfer Manifest generator.
// Gives CNC admins and IT teams an auditable record of every orchestration, Data Service table,
// F95921 role gate, and UDO Classic Page step required to advance a Stack through JDV → JPY → JPD.

export interface OmwTransferManifest {
  readonly schemaVersion: 1
  readonly generatedAt: string
  readonly buildVersion: string
  readonly productCode: '55'
  readonly udoType: 'E1PAGE_CLASSIC'
  readonly stackId: string
  readonly title: string
  readonly cardCount: number
  readonly preflightPassed: boolean
  readonly preflightWarnings: readonly string[]
  readonly readOrchestrations: readonly string[]
  readonly writeOrchestrations: readonly string[]
  readonly dataServiceTables: readonly string[]
  readonly referencedF95921Roles: readonly string[]
  readonly inboundUrlParams: readonly string[]
  readonly cncTransferChecklist: readonly string[]
}

/** Generates a deterministic OMW / Git PR transfer manifest for CNC review and promotion. */
export function buildOmwTransferManifest(
  spec: StackSpec,
  buildVersion: string,
  now = new Date(),
): OmwTransferManifest {
  const findings = lintStackSpec(spec)
  const readOrchestrations: string[] = []
  const writeOrchestrations: string[] = []
  const dataServiceTables: string[] = []
  for (const binding of Object.values(spec.orchestrations)) {
    if (binding.dataService !== undefined) {
      dataServiceTables.push(
        `${binding.dataService.targetName} (${binding.dataService.targetType})`,
      )
    } else if (binding.mode === 'mutation') {
      writeOrchestrations.push(binding.name)
    } else {
      readOrchestrations.push(binding.name)
    }
  }
  const roles = collectSpecReferencedRoles(spec)
  const checklist = [
    'Import Classic Page .zip in Manage Content → Classic Pages (Product Code 55).',
    'Verify home.html is detected as entry file and run smoke check in target path code.',
    ...(writeOrchestrations.length > 0
      ? [
          `Confirm P00950 Orchestration Security for write services: ${writeOrchestrations.join(', ')}.`,
        ]
      : []),
    ...(dataServiceTables.length > 0
      ? [
          `Review direct AIS Data Service read tables (${dataServiceTables.join(', ')}) or replace with governed Orchestrations before JPD920.`,
        ]
      : []),
    ...(roles.length > 0
      ? [
          `Ensure E1STACKS_ORCH_USER_ROLES (F95921) is deployed for UI role rules (${roles.join(', ')}).`,
        ]
      : []),
    'Approve and Share the Classic Page UDO in P98220U / P98220W and advance OMW project via Transfer Activity Rules.',
  ]
  return {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    buildVersion,
    productCode: '55',
    udoType: 'E1PAGE_CLASSIC',
    stackId: spec.meta.id,
    title: spec.meta.title,
    cardCount: spec.cards.length,
    preflightPassed: !hasLintErrors(findings),
    preflightWarnings: findings
      .filter((f) => f.severity === 'warning')
      .map((f) => `${f.code}: ${f.message}`),
    readOrchestrations,
    writeOrchestrations,
    dataServiceTables,
    referencedF95921Roles: roles,
    inboundUrlParams: [...(spec.urlParams ?? [])],
    cncTransferChecklist: checklist,
  }
}

function describeServiceType(binding: StackSpec['orchestrations'][string]): string {
  if (binding.dataService !== undefined) {
    return `AIS Data Service (${binding.dataService.targetType}: ${binding.dataService.targetName})`
  }
  return binding.mode === 'mutation'
    ? 'Orchestration (WRITE / Mutation)'
    : 'Orchestration (Read-only)'
}

function describeWriteGuard(binding: StackSpec['orchestrations'][string]): string {
  if (binding.mode !== 'mutation') {
    return 'Read-only'
  }
  return binding.confirmMessage?.trim()
    ? 'Confirmation prompt required'
    : 'Default confirmation prompt'
}

function formatServiceTableRows(spec: StackSpec): string[] {
  const entries = Object.entries(spec.orchestrations)
  if (entries.length === 0) {
    return ['| _(none)_ | — | — | — |']
  }
  return entries.map(([key, binding]) => {
    const typeLabel = describeServiceType(binding)
    const guard = describeWriteGuard(binding)
    return `| \`${binding.name}\` | ${binding.label} (\`${key}\`) | ${typeLabel} | ${guard} |`
  })
}

function formatPreflightLabel(manifest: OmwTransferManifest): string {
  if (!manifest.preflightPassed) {
    return 'FAILED — resolve preflight errors before promotion'
  }
  if (manifest.preflightWarnings.length > 0) {
    return `Passed with ${manifest.preflightWarnings.length} warning(s)`
  }
  return 'Passed (0 errors, 0 warnings)'
}

function formatScriptsAudit(spec: StackSpec): string[] {
  const scripts = Object.entries(spec.scripts ?? {})
  if (scripts.length === 0) {
    return ['- None (strictly declarative JSON spec — zero Psychoscript bytecode)']
  }
  return scripts.map(
    ([id, script]) =>
      `- \`${id}\` — ${script.label} (${script.mutates === true ? 'Mutating · confined Psychoscript VM' : 'Read-only · confined Psychoscript VM'})`,
  )
}

/** Generates a ticket-ready Markdown CNC / UDO Security & OMW Promotion Review Runbook. */
export function buildCncRunbookMarkdown(
  spec: StackSpec,
  buildVersion: string,
  now = new Date(),
): string {
  const manifest = buildOmwTransferManifest(spec, buildVersion, now)
  const riskProfile =
    manifest.writeOrchestrations.length > 0
      ? `Read + Write (${manifest.writeOrchestrations.length} mutating orchestration${manifest.writeOrchestrations.length === 1 ? '' : 's'})`
      : 'Read-only Inquiry (zero JDE mutations)'
  const preflightLabel = formatPreflightLabel(manifest)

  const lines: string[] = [
    `# JD Edwards Classic Page — CNC & Security Review Runbook`,
    ``,
    `- **Stack Title:** ${spec.meta.title}`,
    `- **Stack ID / UDO:** \`${spec.meta.id}\` (\`${manifest.udoType}\`, Product Code \`${manifest.productCode}\`)`,
    `- **Build Version:** \`${manifest.buildVersion}\``,
    `- **Generated:** ${manifest.generatedAt}`,
    `- **Risk Posture:** ${riskProfile}`,
    `- **Safety Preflight:** ${preflightLabel}`,
    `- **Screens (Cards):** ${spec.cards.map((c, idx) => `${idx + 1}. ${c.title} (\`${c.id}\`)`).join(', ')}`,
    ``,
    `## 1. EnterpriseOne Services & Security (\`P00950\`)`,
    ``,
    `| Service / Target | Binding | Access Mode | Write Safeguard |`,
    `|---|---|---|---|`,
    ...formatServiceTableRows(spec),
    ``,
    `## 2. Role Gates, CaféOne Parameters & Scripting`,
    `- **F95921 Role Checks:** ${manifest.referencedF95921Roles.length > 0 ? manifest.referencedF95921Roles.map((r) => `\`${r}\``).join(', ') : 'None (governed solely by UDO & AIS security)'}`,
    `- **Inbound CaféOne / URL Parameters:** ${manifest.inboundUrlParams.length > 0 ? manifest.inboundUrlParams.map((p) => `\`?${p}=\``).join(', ') : 'None'}`,
    `- **Confined Scripts:**`,
    ...formatScriptsAudit(spec),
    ``,
    `## 3. OMW / UDO Transfer Checklist (\`JDV → JPY → JPD\`)`,
    ...manifest.cncTransferChecklist.map((step) => `- [ ] ${step}`),
  ]
  if (manifest.preflightWarnings.length > 0) {
    lines.push(``, `## 4. Preflight Warnings to Review`)
    for (const warning of manifest.preflightWarnings) {
      lines.push(`- ${warning}`)
    }
  }
  return `${lines.join('\n')}\n`
}
