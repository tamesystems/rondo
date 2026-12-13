import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import type {
  JdeMutationOutcomeStatus,
  JdeReplyPolicy,
  JdeReplyStatus,
} from '@tamesystems/jde-wire'

import {
  buildCapturedFixture,
  classifyFixtureReply,
  fixtureFilename,
  validateFixtureEnvelope,
  type CapturedFixture,
  type CaptureEnvironment,
  type CaptureKind,
  type CaptureOutcome,
} from './sanitize.ts'

/**
 * Options for `captureJdeFixtureFile`.
 *
 * @public
 */
export interface CaptureJdeFixtureFileOptions {
  readonly inputPath: string
  readonly outDir: string
  readonly page: string
  readonly orchestration: string
  readonly environment: CaptureEnvironment
  readonly kind?: CaptureKind | undefined
  readonly status?: number | undefined
  readonly capturedAt?: string | undefined
  readonly policy?: JdeReplyPolicy | undefined
}

/**
 * Result returned by `captureJdeFixtureFile` after sanitizing and writing a fixture JSON file.
 *
 * @public
 */
export interface CapturedFixtureFileResult {
  readonly outputPath: string
  readonly filename: string
  readonly fixture: CapturedFixture
}

/**
 * Reads a raw captured JD Edwards AIS JSON file, sanitizes all secrets and PII via
 * `sanitizeCapturedPayload`, classifies the sanitized payload with `@tamesystems/jde-wire`, and
 * writes a replayable fixture envelope under `outDir`.
 *
 * @public
 */
export function captureJdeFixtureFile(
  options: CaptureJdeFixtureFileOptions,
): CapturedFixtureFileResult {
  const rawText = readFileSync(resolve(options.inputPath), 'utf8')
  const rawPayload: unknown = JSON.parse(rawText)
  const fixture = buildCapturedFixture({
    page: options.page,
    orchestration: options.orchestration,
    environment: options.environment,
    kind: options.kind,
    status: options.status,
    capturedAt: options.capturedAt,
    policy: options.policy,
    response: rawPayload,
  })
  const targetDir = resolve(options.outDir)
  mkdirSync(targetDir, { recursive: true })
  const filename = fixtureFilename(fixture)
  const outputPath = join(targetDir, filename)
  writeFileSync(outputPath, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8')
  return { outputPath, filename, fixture }
}

/**
 * Options for `auditFixtureDirectory`.
 *
 * @public
 */
export interface AuditFixtureDirectoryOptions {
  readonly minCaptures?: number | undefined
  readonly policy?: JdeReplyPolicy | undefined
  readonly checkDuplicates?: boolean | undefined
}

/**
 * Summary returned by `auditFixtureDirectory`.
 *
 * @public
 */
export interface FixtureAuditReport {
  readonly checked: number
  readonly failures: readonly string[]
}

function auditSingleFixtureFile(
  directory: string,
  file: string,
  policy: JdeReplyPolicy | undefined,
  checkDuplicates: boolean,
  seen: Set<string>,
): string | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(join(directory, file), 'utf8'))
  } catch {
    return `${file}: invalid JSON`
  }
  const validation = validateFixtureEnvelope(raw)
  if (!validation.valid) {
    return `${file}: invalid fixture envelope (${validation.errors.join('; ')})`
  }
  const { fixture } = validation
  const actual = classifyFixtureReply(fixture, policy)
  if (actual.outcome !== fixture.expected) {
    return `${file}: JDE contract drift (expected outcome ${fixture.expected}, got ${actual.outcome})`
  }
  if (
    fixture.expectedReplyStatus !== undefined &&
    actual.replyStatus !== fixture.expectedReplyStatus
  ) {
    return `${file}: JDE contract drift (expected replyStatus ${fixture.expectedReplyStatus}, got ${actual.replyStatus})`
  }
  const key = JSON.stringify([fixture.page, fixture.orchestration, fixture.kind, fixture.expected])
  if (checkDuplicates && seen.has(key)) {
    return `${file}: duplicate page, orchestration, kind, and expected outcome`
  }
  seen.add(key)
  return undefined
}

/**
 * Verifies every `.json` fixture envelope in `directory` against `@tamesystems/jde-wire`
 * production classification rules so AIS wire-format drift is caught immediately.
 *
 * @public
 */
export function auditFixtureDirectory(
  directory: string,
  options: AuditFixtureDirectoryOptions = {},
): FixtureAuditReport {
  const minCaptures = options.minCaptures ?? 0
  const checkDuplicates = options.checkDuplicates ?? true
  const resolvedDir = resolve(directory)
  const failures: string[] = []
  const seen = new Set<string>()
  let checked = 0

  const entries = existsSync(resolvedDir)
    ? [...readdirSync(resolvedDir, { withFileTypes: true })].sort((a, b) =>
        a.name.localeCompare(b.name),
      )
    : []

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) {
      continue
    }
    const problem = auditSingleFixtureFile(
      resolvedDir,
      entry.name,
      options.policy,
      checkDuplicates,
      seen,
    )
    if (problem !== undefined) {
      failures.push(problem)
      continue
    }
    checked += 1
  }

  if (checked < minCaptures) {
    failures.push(`Expected at least ${minCaptures} JDE fixture(s), found ${checked}`)
  }

  return { checked, failures }
}

export type {
  CapturedFixture,
  CaptureEnvironment,
  CaptureKind,
  CaptureOutcome,
  JdeMutationOutcomeStatus,
  JdeReplyPolicy,
  JdeReplyStatus,
}
