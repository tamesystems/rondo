import { hasLintErrors, lintStackSpec, type LintFinding } from './lint.ts'
import { buildCncRunbookMarkdown, buildOmwTransferManifest } from './omw-manifest.ts'
import { parseStackSpec, type StackSpec } from './spec.ts'

// Git-backed team persistence helpers producing deterministic, minimal-diff canonical JSON
// and PR-ready repository bundles alongside Mode A F55STACKS publishing.

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortDeep)
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const val = (value as Record<string, unknown>)[key]
      if (val !== undefined) {
        out[key] = sortDeep(val)
      }
    }
    return out
  }
  return value
}

/** Serializes a `StackSpec` with deterministic alphabetical keys, 2-space indent, and trailing LF for clean Git PR diffs. */
export function serializeCanonicalStackJson(spec: StackSpec): string {
  return `${JSON.stringify(sortDeep(spec), null, 2)}\n`
}

export interface GitStackBundleOptions {
  readonly spec: StackSpec
  readonly buildVersion: string
  readonly environment?: string | undefined
  readonly author?: string | undefined
  readonly changelogNote?: string | undefined
  readonly now?: Date | undefined
}

export interface GitStackBundle {
  readonly stackDir: string
  readonly files: Readonly<Record<string, string>>
  readonly preflightPassed: boolean
  readonly findings: readonly LintFinding[]
}

const VALIDATE_WORKFLOW_YAML = `name: Validate E1 Stacks

on:
  pull_request:
    paths:
      - 'stacks/**/stack.json'

jobs:
  lint-stacks:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm run verify
`

/** Builds a PR-ready Git repository bundle for a Stack (canonical JSON, OMW CNC runbook, CHANGELOG, and CI workflow). */
export function buildGitStackBundle(options: GitStackBundleOptions): GitStackBundle {
  const { spec, buildVersion } = options
  const now = options.now ?? new Date()
  const safeId =
    spec.meta.id
      .trim()
      .toLowerCase()
      .replaceAll(/[^a-z0-9._-]+/g, '-') || 'e1-stack'
  const stackDir = `stacks/${safeId}`
  const findings = lintStackSpec(spec)
  const manifest = buildOmwTransferManifest(spec, buildVersion, now)
  const runbookMd = buildCncRunbookMarkdown(spec, buildVersion, now)
  const dateStr = now.toISOString().slice(0, 10)
  const envTag = options.environment ? ` (${options.environment.trim().toUpperCase()})` : ''
  const authorTag = options.author ? ` by ${options.author.trim()}` : ''
  const note = options.changelogNote?.trim() || 'Updated Stack specification.'
  const changelog = [
    `# Changelog — ${spec.meta.title}`,
    '',
    `## ${buildVersion} — ${dateStr}${envTag}`,
    `- ${note}${authorTag}`,
    `- Cards: ${spec.cards.length} · Read services: ${manifest.readOrchestrations.length} · Write services: ${manifest.writeOrchestrations.length}`,
    '',
  ].join('\n')

  return {
    stackDir,
    preflightPassed: !hasLintErrors(findings),
    findings,
    files: {
      [`${stackDir}/stack.json`]: serializeCanonicalStackJson(spec),
      [`${stackDir}/omw-manifest.json`]: `${JSON.stringify(manifest, null, 2)}\n`,
      [`${stackDir}/CNC_RUNBOOK.md`]: `${runbookMd.trimEnd()}\n`,
      [`${stackDir}/CHANGELOG.md`]: changelog,
      '.github/workflows/validate-e1-stacks.yml': VALIDATE_WORKFLOW_YAML,
    },
  }
}

export type ImportCanonicalStackResult =
  | { readonly ok: true; readonly spec: StackSpec; readonly findings: readonly LintFinding[] }
  | { readonly ok: false; readonly error: string }

/** Parses and lints a Git-stored `stack.json` document before loading it into Studio. */
export function importCanonicalStackJson(raw: string): ImportCanonicalStackResult {
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(raw)
  } catch (caught: unknown) {
    return {
      ok: false,
      error: caught instanceof Error ? `Invalid JSON: ${caught.message}` : 'Invalid JSON.',
    }
  }
  const parsed = parseStackSpec(parsedJson)
  if (!parsed.ok) {
    return { ok: false, error: parsed.errors.join(' ') }
  }
  return { ok: true, spec: parsed.spec, findings: lintStackSpec(parsed.spec) }
}
