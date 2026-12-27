import { createHash, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'

// GC-16.1 (SOL-18): SLSA / In-Toto pre-tag digest-bound qualification predicates and release
// admission gate. Binds every candidate artifact SHA-256 to passing gate receipts and live
// M1-M11 guarantee evidence before `git tag` or promotion, preventing rebuild-after-test drift
// and empty `guaranteesCovered` manifests.

export const IN_TOTO_STATEMENT_TYPE = 'https://in-toto.io/Statement/v1' as const
export const SLSA_QUALIFICATION_PREDICATE_TYPE =
  'https://tamesystems.com/rondo/qualification/v1' as const

export const REQUIRED_RELEASE_GUARANTEES: readonly string[] = Object.freeze([
  'M1',
  'M2',
  'M3',
  'M4',
  'M5',
  'M6',
  'M7',
  'M8',
  'M9',
  'M10',
  'M11',
])

export interface InTotoSubject {
  readonly name: string
  readonly digest: {
    readonly sha256: string
  }
  readonly bytes: number
}

export interface QualificationGateReceipt {
  readonly id: string
  readonly status: 'passed' | 'failed' | 'skipped'
  readonly exitCode: number
  readonly inputDigest?: string | undefined
}

export interface ReleaseQualificationPredicate {
  readonly version: string
  readonly commit: string
  readonly generatedAt: string
  readonly guaranteeEvidencePath: string
  readonly guaranteeEvidenceSha256: string
  readonly guaranteesCovered: readonly string[]
  readonly gateReceipts: readonly QualificationGateReceipt[]
}

export interface InTotoQualificationStatement {
  readonly _type: typeof IN_TOTO_STATEMENT_TYPE
  readonly subject: readonly InTotoSubject[]
  readonly predicateType: typeof SLSA_QUALIFICATION_PREDICATE_TYPE
  readonly predicate: ReleaseQualificationPredicate
}

export interface SignedQualificationEnvelope {
  readonly statement: InTotoQualificationStatement
  readonly keyId: string
  readonly algorithm: 'ed25519'
  readonly signatureBase64: string
}

export interface ParsedGuaranteeEvidenceEntry {
  readonly id: string
  readonly title: string
}

export interface ParsedGuaranteeEvidence {
  readonly version: number
  readonly entries: readonly ParsedGuaranteeEvidenceEntry[]
  readonly ids: readonly string[]
}

function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item))
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).toSorted()) {
      const entry = (value as Record<string, unknown>)[key]
      if (entry !== undefined) {
        out[key] = canonicalizeValue(entry)
      }
    }
    return out
  }
  return value
}

export function canonicalStatementBytes(statement: InTotoQualificationStatement): Buffer {
  return Buffer.from(JSON.stringify(canonicalizeValue(statement)), 'utf8')
}

function parseSingleGuaranteeEntry(
  rawEntry: unknown,
  seen: Set<string>,
): ParsedGuaranteeEvidenceEntry {
  if (typeof rawEntry !== 'object' || rawEntry === null || Array.isArray(rawEntry)) {
    throw new Error('Every guarantee-evidence.json entry must be an object.')
  }
  const rec = rawEntry as Record<string, unknown>
  if (typeof rec.id !== 'string' || rec.id.trim() === '') {
    throw new Error('Every guarantee-evidence.json entry must have a non-empty string "id".')
  }
  const id = rec.id.trim()
  if (seen.has(id)) {
    throw new Error(`Duplicate guarantee id "${id}" in guarantee-evidence.json.`)
  }
  seen.add(id)
  const title = typeof rec.title === 'string' && rec.title.trim() !== '' ? rec.title.trim() : id
  return { id, title }
}

/**
 * Strictly parses `docs/verifiability/guarantee-evidence.json`.
 * Rejects wrong top-level keys (such as the historical `guarantees` typo instead of `entries`)
 * and rejects empty or malformed entry lists.
 */
export function parseGuaranteeEvidenceEntries(rawJson: string): ParsedGuaranteeEvidence {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch (error: unknown) {
    throw new Error(
      `Invalid guarantee-evidence.json: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('guarantee-evidence.json must be a JSON object.')
  }
  const obj = parsed as Record<string, unknown>
  if (!Array.isArray(obj.entries)) {
    const wrongKeyHint = Array.isArray(obj.guarantees)
      ? ' (found legacy/wrong key "guarantees" instead of "entries")'
      : ''
    throw new Error(
      `guarantee-evidence.json must declare a non-empty "entries" array${wrongKeyHint}.`,
    )
  }
  if (obj.entries.length === 0) {
    throw new Error('guarantee-evidence.json "entries" array must not be empty.')
  }
  const seen = new Set<string>()
  const entries = obj.entries.map((rawEntry) => parseSingleGuaranteeEntry(rawEntry, seen))
  const version = typeof obj.version === 'number' && Number.isInteger(obj.version) ? obj.version : 1
  return {
    version,
    entries,
    ids: entries.map((entry) => entry.id),
  }
}

export function buildQualificationStatement(options: {
  readonly root: string
  readonly version: string
  readonly commit: string
  readonly artifactPaths: readonly string[]
  readonly gateReceipts: readonly QualificationGateReceipt[]
  readonly evidencePath?: string | undefined
  readonly generatedAt?: string | undefined
}): InTotoQualificationStatement {
  const root = resolve(options.root)
  if (options.artifactPaths.length === 0) {
    throw new Error('Cannot build qualification statement with zero candidate artifacts.')
  }
  const subjects: InTotoSubject[] = []
  for (const rawPath of options.artifactPaths) {
    const absPath = resolve(root, rawPath)
    if (!existsSync(absPath)) {
      throw new Error(`Candidate artifact missing on disk: ${rawPath}`)
    }
    subjects.push({
      name: relative(root, absPath).replaceAll('\\', '/'),
      digest: { sha256: sha256File(absPath) },
      bytes: statSync(absPath).size,
    })
  }
  const evidenceAbs = resolve(
    root,
    options.evidencePath ?? join('docs', 'verifiability', 'guarantee-evidence.json'),
  )
  if (!existsSync(evidenceAbs)) {
    throw new Error(`Missing guarantee evidence file: ${evidenceAbs}`)
  }
  const evidenceRaw = readFileSync(evidenceAbs, 'utf8')
  const parsedEvidence = parseGuaranteeEvidenceEntries(evidenceRaw)

  return {
    _type: IN_TOTO_STATEMENT_TYPE,
    subject: subjects.toSorted((a, b) => a.name.localeCompare(b.name)),
    predicateType: SLSA_QUALIFICATION_PREDICATE_TYPE,
    predicate: {
      version: options.version,
      commit: options.commit,
      generatedAt: options.generatedAt ?? new Date().toISOString(),
      guaranteeEvidencePath: relative(root, evidenceAbs).replaceAll('\\', '/'),
      guaranteeEvidenceSha256: sha256File(evidenceAbs),
      guaranteesCovered: parsedEvidence.ids,
      gateReceipts: [...options.gateReceipts],
    },
  }
}

export function signQualificationStatement(
  statement: InTotoQualificationStatement,
  privateKeyPem: string,
  keyId: string,
): SignedQualificationEnvelope {
  if (keyId.trim() === '') {
    throw new Error('keyId must be a non-empty string.')
  }
  const signature = cryptoSign(null, canonicalStatementBytes(statement), privateKeyPem)
  return {
    statement,
    keyId: keyId.trim(),
    algorithm: 'ed25519',
    signatureBase64: signature.toString('base64'),
  }
}

export function verifyQualificationStatementSignature(
  envelope: SignedQualificationEnvelope,
  publicKeyPem: string,
): boolean {
  if (envelope.algorithm !== 'ed25519') {
    return false
  }
  try {
    return cryptoVerify(
      null,
      canonicalStatementBytes(envelope.statement),
      publicKeyPem,
      Buffer.from(envelope.signatureBase64, 'base64'),
    )
  } catch {
    return false
  }
}

export interface AdmitReleaseOptions {
  readonly root: string
  readonly statement: InTotoQualificationStatement
  readonly expectedCommit: string
  readonly requiredGateIds: readonly string[]
  readonly requiredGuarantees?: readonly string[] | undefined
  readonly signedEnvelope?: SignedQualificationEnvelope | undefined
  readonly publicKeyPem?: string | undefined
  readonly requireSignature?: boolean | undefined
}

export interface ReleaseAdmissionDecision {
  readonly admitted: boolean
  readonly failures: readonly string[]
  readonly admittedDigests: Readonly<Record<string, string>>
}

function validateSubjectsOnDisk(
  root: string,
  subjects: readonly InTotoSubject[],
  failures: string[],
): Record<string, string> {
  const digests: Record<string, string> = {}
  if (subjects.length === 0) {
    failures.push('Qualification statement lists zero subject artifacts.')
    return digests
  }
  for (const subject of subjects) {
    if (typeof subject.name !== 'string' || subject.name.trim() === '') {
      failures.push('Qualification subject has an empty artifact name.')
      continue
    }
    const absPath = resolve(root, subject.name)
    if (!existsSync(absPath)) {
      failures.push(`Admitted artifact missing on disk: ${subject.name}`)
      continue
    }
    const actualDigest = sha256File(absPath)
    if (actualDigest !== subject.digest.sha256) {
      failures.push(
        `Artifact digest drift for ${subject.name}: expected ${subject.digest.sha256}, found ${actualDigest} (rebuild-after-test is forbidden).`,
      )
      continue
    }
    digests[subject.name] = actualDigest
  }
  return digests
}

function validateEvidenceAndGuarantees(
  root: string,
  predicate: ReleaseQualificationPredicate,
  requiredGuarantees: readonly string[],
  failures: string[],
): void {
  if (predicate.guaranteesCovered.length === 0) {
    failures.push('Qualification predicate has empty guaranteesCovered list.')
  }
  const covered = new Set(predicate.guaranteesCovered)
  for (const requiredId of requiredGuarantees) {
    if (!covered.has(requiredId)) {
      failures.push(`Qualification predicate is missing required guarantee "${requiredId}".`)
    }
  }
  const evidenceAbs = resolve(root, predicate.guaranteeEvidencePath)
  if (!existsSync(evidenceAbs)) {
    failures.push(`Guarantee evidence file missing on disk: ${predicate.guaranteeEvidencePath}`)
    return
  }
  const actualSha = sha256File(evidenceAbs)
  if (actualSha !== predicate.guaranteeEvidenceSha256) {
    failures.push(
      `Guarantee evidence digest drift: expected ${predicate.guaranteeEvidenceSha256}, found ${actualSha}.`,
    )
    return
  }
  try {
    const parsed = parseGuaranteeEvidenceEntries(readFileSync(evidenceAbs, 'utf8'))
    const diskIds = new Set(parsed.ids)
    for (const id of predicate.guaranteesCovered) {
      if (!diskIds.has(id)) {
        failures.push(
          `Claimed guarantee "${id}" is not present in ${predicate.guaranteeEvidencePath}.`,
        )
      }
    }
  } catch (error: unknown) {
    failures.push(error instanceof Error ? error.message : String(error))
  }
}

function validateGateReceipts(
  receipts: readonly QualificationGateReceipt[],
  requiredGateIds: readonly string[],
  expectedCommit: string | undefined,
  failures: string[],
): void {
  const byId = new Map<string, QualificationGateReceipt>()
  for (const receipt of receipts) {
    byId.set(receipt.id, receipt)
    if (receipt.status !== 'passed' || receipt.exitCode !== 0) {
      failures.push(
        `Gate receipt "${receipt.id}" did not pass (status=${receipt.status}, exitCode=${receipt.exitCode}).`,
      )
    }
    if (expectedCommit !== undefined && expectedCommit.trim() !== '') {
      const actualDigest = receipt.inputDigest?.trim() ?? ''
      if (actualDigest === '') {
        failures.push(
          `Gate receipt "${receipt.id}" is missing required inputDigest binding for commit ${expectedCommit.trim()}.`,
        )
      } else if (actualDigest !== expectedCommit.trim()) {
        failures.push(
          `Gate receipt "${receipt.id}" inputDigest mismatch: expected ${expectedCommit.trim()}, found ${actualDigest}.`,
        )
      }
    }
  }
  for (const gateId of requiredGateIds) {
    if (!byId.has(gateId)) {
      failures.push(`Missing required gate receipt "${gateId}".`)
    }
  }
}

/**
 * Fail-closed pre-tag admission gate: verifies artifact digests on disk, M1-M11 evidence
 * integrity, passing gate receipts, commit binding, and optional Ed25519 signature.
 */
export function admitReleaseByDigest(options: AdmitReleaseOptions): ReleaseAdmissionDecision {
  const root = resolve(options.root)
  const failures: string[] = []
  const { statement } = options

  if (statement._type !== IN_TOTO_STATEMENT_TYPE) {
    failures.push(`Unsupported in-toto statement type: ${String(statement._type)}`)
  }
  if (statement.predicateType !== SLSA_QUALIFICATION_PREDICATE_TYPE) {
    failures.push(`Unsupported qualification predicateType: ${String(statement.predicateType)}`)
  }
  if (statement.predicate.commit !== options.expectedCommit) {
    failures.push(
      `Commit mismatch: statement binds ${statement.predicate.commit}, expected ${options.expectedCommit}.`,
    )
  }

  const admittedDigests = validateSubjectsOnDisk(root, statement.subject, failures)
  validateEvidenceAndGuarantees(
    root,
    statement.predicate,
    options.requiredGuarantees ?? REQUIRED_RELEASE_GUARANTEES,
    failures,
  )
  validateGateReceipts(
    statement.predicate.gateReceipts,
    options.requiredGateIds,
    options.expectedCommit,
    failures,
  )

  if (options.requireSignature === true || options.publicKeyPem !== undefined) {
    if (options.signedEnvelope === undefined || options.publicKeyPem === undefined) {
      failures.push('Signed qualification envelope and publicKeyPem are required for admission.')
    } else if (
      canonicalStatementBytes(options.signedEnvelope.statement).compare(
        canonicalStatementBytes(statement),
      ) !== 0
    ) {
      failures.push('Signed envelope payload does not match the candidate qualification statement.')
    } else if (
      !verifyQualificationStatementSignature(options.signedEnvelope, options.publicKeyPem)
    ) {
      failures.push('Qualification statement Ed25519 signature verification failed.')
    }
  }

  return {
    admitted: failures.length === 0,
    failures,
    admittedDigests: failures.length === 0 ? admittedDigests : {},
  }
}

export interface UmbrellaSubpathParityResult {
  readonly ok: boolean
  readonly subpathCount: number
  readonly failures: readonly string[]
}

function auditPublishedSubpathTarget(
  key: string,
  devExports: Readonly<Record<string, unknown>>,
  target: { readonly types?: string; readonly default?: string } | undefined,
  failures: string[],
): void {
  if (!Object.hasOwn(devExports, key)) {
    failures.push(`packages/jde subpath "${key}" exists in publishConfig.exports but not exports.`)
  }
  const hasDistTypes = typeof target?.types === 'string' && target.types.startsWith('./dist/')
  const hasDistDefault = typeof target?.default === 'string' && target.default.startsWith('./dist/')
  if (!hasDistTypes || !hasDistDefault) {
    failures.push(
      `packages/jde publishConfig.exports["${key}"] must map both types and default under ./dist/.`,
    )
  }
}

/**
 * Verifies `@tamesystems/jde` umbrella subpath parity between `exports`, `publishConfig.exports`,
 * and actual TypeScript source entrypoints (all 38 entrypoints).
 */
export function auditUmbrellaSubpathParity(root: string): UmbrellaSubpathParityResult {
  const pkgDir = resolve(root, 'packages', 'jde')
  const manifestPath = join(pkgDir, 'package.json')
  if (!existsSync(manifestPath)) {
    return { ok: false, subpathCount: 0, failures: ['Missing packages/jde/package.json.'] }
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    readonly exports?: Readonly<Record<string, unknown>>
    readonly publishConfig?: {
      readonly exports?: Readonly<
        Record<string, { readonly types?: string; readonly default?: string }>
      >
      readonly provenance?: unknown
    }
  }
  const devExports = manifest.exports ?? {}
  const pubExports = manifest.publishConfig?.exports ?? {}
  const failures: string[] = []
  const devKeys = Object.keys(devExports)
    .filter((key) => key !== './package.json')
    .toSorted()
  const pubKeys = Object.keys(pubExports)
    .filter((key) => key !== './package.json')
    .toSorted()

  if (manifest.publishConfig?.provenance !== true) {
    failures.push('packages/jde/package.json must set publishConfig.provenance = true.')
  }
  for (const key of devKeys) {
    if (!Object.hasOwn(pubExports, key)) {
      failures.push(
        `packages/jde subpath "${key}" exists in exports but not publishConfig.exports.`,
      )
    }
    const srcRel = devExports[key]
    if (typeof srcRel === 'string' && !existsSync(resolve(pkgDir, srcRel))) {
      failures.push(`packages/jde subpath "${key}" source file missing: ${srcRel}`)
    }
  }
  for (const key of pubKeys) {
    auditPublishedSubpathTarget(key, devExports, pubExports[key], failures)
  }
  return {
    ok: failures.length === 0,
    subpathCount: pubKeys.length,
    failures,
  }
}

export function describeReleaseArtifactName(filePath: string): string {
  return basename(filePath)
}
