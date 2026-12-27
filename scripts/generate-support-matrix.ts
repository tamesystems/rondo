import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { auditUmbrellaSubpathParity, parseGuaranteeEvidenceEntries } from './release-admission.ts'

// GC-16.3 (SOL-18 / SOL-20): GSN Tiered `claims.json` v2 validator & deterministic support matrix
// generator. Derives public platform-fit and readiness facts directly from committed evidence
// receipts so manual drift or unverified overclaims fail CI.

export type GsnClaimTier = 'verified-live' | 'verified-hermetic' | 'conditional-opt-in' | 'gap'

export interface GsnClaimEntry {
  readonly id: string
  readonly area: string
  readonly tier: GsnClaimTier
  readonly statement: string
  readonly expectedUmbrellaSubpathCount?: number | undefined
  readonly evidenceRefs: readonly string[]
  readonly openDecisions: readonly string[]
  readonly forbiddenOverclaims: readonly string[]
}

export interface GsnClaimsFile {
  readonly schema: 'rondo-gsn-claims-v2'
  readonly version: 2
  readonly claims: readonly GsnClaimEntry[]
}

const VALID_TIERS: ReadonlySet<string> = new Set([
  'verified-live',
  'verified-hermetic',
  'conditional-opt-in',
  'gap',
])

export function loadGsnClaims(root: string): GsnClaimsFile {
  const path = resolve(root, 'docs', 'verifiability', 'claims.json')
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as GsnClaimsFile
  if (parsed.schema !== 'rondo-gsn-claims-v2' || parsed.version !== 2) {
    throw new Error(`Unsupported claims.json schema: ${String(parsed.schema)}`)
  }
  return parsed
}

function validateSingleGsnClaim(
  root: string,
  claim: GsnClaimEntry,
  umbrellaSubpathCount: number,
  seenIds: Set<string>,
  failures: string[],
): void {
  if (seenIds.has(claim.id)) {
    failures.push(`Duplicate GSN claim id "${claim.id}".`)
  }
  seenIds.add(claim.id)
  if (!VALID_TIERS.has(claim.tier)) {
    failures.push(`Claim "${claim.id}" has invalid GSN tier "${String(claim.tier)}".`)
  }
  if (claim.statement.trim() === '' || claim.statement.includes('\n')) {
    failures.push(`Claim "${claim.id}" statement must be a non-empty single line.`)
  }
  if (claim.evidenceRefs.length === 0) {
    failures.push(`Claim "${claim.id}" must cite at least one evidenceRef.`)
  }
  for (const ref of claim.evidenceRefs) {
    if (!existsSync(resolve(root, ref))) {
      failures.push(`Claim "${claim.id}" cites missing evidenceRef "${ref}".`)
    }
  }
  if (
    claim.tier === 'verified-live' &&
    !claim.evidenceRefs.some((ref) => ref.startsWith('fixtures/jde/') && ref.includes('live'))
  ) {
    failures.push(
      `Claim "${claim.id}" is marked verified-live but cites no live fixture under fixtures/jde/.`,
    )
  }
  if (
    claim.expectedUmbrellaSubpathCount !== undefined &&
    claim.expectedUmbrellaSubpathCount !== umbrellaSubpathCount
  ) {
    failures.push(
      `Claim "${claim.id}" declares ${claim.expectedUmbrellaSubpathCount} umbrella subpaths, but packages/jde/package.json exports ${umbrellaSubpathCount}.`,
    )
  }
}

export function validateGsnClaims(root: string, claimsFile: GsnClaimsFile): readonly string[] {
  const failures: string[] = []
  const seenIds = new Set<string>()
  const umbrella = auditUmbrellaSubpathParity(root)
  if (!umbrella.ok) {
    failures.push(...umbrella.failures)
  }

  for (const claim of claimsFile.claims) {
    validateSingleGsnClaim(root, claim, umbrella.subpathCount, seenIds, failures)
  }
  return failures
}

/** Rejects public copy containing any forbidden overclaim phrase from `claims.json`. */
export function auditTextForForbiddenOverclaims(
  sourceLabel: string,
  text: string,
  claimsFile: GsnClaimsFile,
): readonly string[] {
  const lower = text.toLowerCase()
  const violations: string[] = []
  for (const claim of claimsFile.claims) {
    for (const phrase of claim.forbiddenOverclaims) {
      if (phrase.trim() !== '' && lower.includes(phrase.toLowerCase())) {
        violations.push(
          `${sourceLabel}: contains forbidden overclaim "${phrase}" contradicted by GSN claim ${claim.id} (tier=${claim.tier}).`,
        )
      }
    }
  }
  return violations
}

function countLiveJdeFixtures(root: string): { readonly total: number; readonly live: number } {
  const dir = resolve(root, 'fixtures', 'jde')
  if (!existsSync(dir)) {
    return { total: 0, live: 0 }
  }
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'))
  const live = files.filter((name) => name.includes('-live--'))
  return { total: files.length, live: live.length }
}

/** Deterministically renders `docs/verifiability/SUPPORT_MATRIX.generated.md` from receipts. */
export function generateSupportMatrixMarkdown(root: string): string {
  const claimsFile = loadGsnClaims(root)
  const validationFailures = validateGsnClaims(root, claimsFile)
  if (validationFailures.length > 0) {
    throw new Error(`GSN claims validation failed:\n${validationFailures.join('\n')}`)
  }

  const evidencePath = resolve(root, 'docs', 'verifiability', 'guarantee-evidence.json')
  const evidence = parseGuaranteeEvidenceEntries(readFileSync(evidencePath, 'utf8'))
  const umbrella = auditUmbrellaSubpathParity(root)
  const fixtures = countLiveJdeFixtures(root)

  const lines: string[] = [
    '<!-- AUTO-GENERATED by scripts/generate-support-matrix.ts — DO NOT EDIT BY HAND -->',
    '',
    '# Rondo Support & Guarantee Readiness Matrix (Generated)',
    '',
    'This matrix is mechanically derived from `docs/verifiability/claims.json`, `docs/verifiability/guarantee-evidence.json`, `packages/jde/package.json`, and `fixtures/jde/`.',
    '',
    '## Receipt Summary',
    '',
    `- **Guarantee & promise entries tracked:** ${evidence.entries.length} (${evidence.ids.filter((id) => id.startsWith('M')).length} M-series, ${evidence.ids.filter((id) => id.startsWith('E')).length} E-series, ${evidence.ids.filter((id) => id.startsWith('package:')).length} SDK promises)`,
    `- **\`@tamesystems/jde\` umbrella entrypoints:** ${umbrella.subpathCount}`,
    `- **Captured JDE fixtures:** ${fixtures.total} total (${fixtures.live} live-recorded)`,
    '',
    '## GSN Tiered Claims',
    '',
    '| Claim ID | Area | Tier | Statement | Open Decisions | Evidence |',
    '| --- | --- | --- | --- | --- | --- |',
  ]

  for (const claim of claimsFile.claims) {
    const decisions = claim.openDecisions.length > 0 ? claim.openDecisions.join(', ') : 'None'
    const refs = claim.evidenceRefs.map((ref) => `\`${ref}\``).join('<br>')
    lines.push(
      `| \`${claim.id}\` | ${claim.area} | \`${claim.tier}\` | ${claim.statement} | ${decisions} | ${refs} |`,
    )
  }

  lines.push('')
  return `${lines.join('\n')}`
}

export const GENERATED_SUPPORT_MATRIX_REL_PATH = join(
  'docs',
  'verifiability',
  'SUPPORT_MATRIX.generated.md',
)

export function verifyGeneratedSupportMatrix(root: string): {
  readonly ok: boolean
  readonly message: string
} {
  const expected = generateSupportMatrixMarkdown(root)
  const target = resolve(root, GENERATED_SUPPORT_MATRIX_REL_PATH)
  if (!existsSync(target)) {
    return {
      ok: false,
      message: `Missing ${GENERATED_SUPPORT_MATRIX_REL_PATH}. Run: node scripts/generate-support-matrix.ts`,
    }
  }
  const actual = readFileSync(target, 'utf8')
  if (actual !== expected) {
    return {
      ok: false,
      message: `${GENERATED_SUPPORT_MATRIX_REL_PATH} is out of date. Run: node scripts/generate-support-matrix.ts`,
    }
  }
  return { ok: true, message: `${GENERATED_SUPPORT_MATRIX_REL_PATH} matches receipts.` }
}

function main(): void {
  const root = resolve('.')
  const checkOnly = process.argv.includes('--check')
  if (checkOnly) {
    const verdict = verifyGeneratedSupportMatrix(root)
    if (!verdict.ok) {
      process.stderr.write(`${verdict.message}\n`)
      process.exitCode = 1
      return
    }
    process.stdout.write(`ok  ${verdict.message}\n`)
    return
  }
  const rendered = generateSupportMatrixMarkdown(root)
  const target = resolve(root, GENERATED_SUPPORT_MATRIX_REL_PATH)
  writeFileSync(target, rendered, 'utf8')
  process.stdout.write(`wrote ${GENERATED_SUPPORT_MATRIX_REL_PATH}\n`)
}

if (import.meta.main) {
  main()
}
