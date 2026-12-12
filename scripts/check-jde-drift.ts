import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { any, enum_, number, object, parseSafe, string } from 'remix/data-schema'

import { classifyJdeOutcome } from '../packages/rondo-stacks/src/classify.ts'

// Validates captured live/staging JDE AIS orchestration replies in `fixtures/jde/` against
// production classification rules so real AIS wire-format changes are caught immediately.

export const CAPTURE_ENVIRONMENTS = ['STAGING', 'JDV920', 'PY920', 'DV920', 'JPS920'] as const
export const CAPTURE_KINDS = ['ordinary', 'grouped'] as const
export const CAPTURE_OUTCOMES = ['success', 'failure', 'unknown'] as const

const CaptureEnvelopeSchema = object({
  page: string().refine((value) => value.length > 0, 'expected page'),
  orchestration: string().refine((value) => value.length > 0, 'expected orchestration'),
  kind: enum_(CAPTURE_KINDS),
  expected: enum_(CAPTURE_OUTCOMES),
  status: number().refine((value) => Number.isInteger(value) && value >= 100 && value <= 599),
  capturedAt: string().refine((value) => !Number.isNaN(Date.parse(value)), 'expected ISO date'),
  environment: enum_(CAPTURE_ENVIRONMENTS),
  response: any(),
})

export type CaptureOutcome = (typeof CAPTURE_OUTCOMES)[number]
export type CaptureKind = (typeof CAPTURE_KINDS)[number]
export type CaptureEnvironment = (typeof CAPTURE_ENVIRONMENTS)[number]

export interface CapturedFixture {
  readonly page: string
  readonly orchestration: string
  readonly kind: CaptureKind
  readonly expected: CaptureOutcome
  readonly status: number
  readonly capturedAt: string
  readonly environment: CaptureEnvironment
  readonly response: unknown
}

export function classifyCapturedReply(
  response: unknown,
  status: number,
  _kind: CaptureKind = 'ordinary',
): CaptureOutcome {
  if (status >= 500) {
    return 'unknown'
  }
  if (status >= 400) {
    return 'failure'
  }
  return classifyJdeOutcome(response).status
}

export function auditCapturedFixtures(
  directory: string,
  { minCaptures = 0 } = {},
): { checked: number; failures: string[] } {
  const failures: string[] = []
  const seen = new Set<string>()
  const entries = existsSync(directory) ? readdirSync(directory, { withFileTypes: true }) : []

  for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
    const file = entry.name
    if (!entry.isFile() || !file.endsWith('.json')) {
      continue
    }
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(join(directory, file), 'utf8'))
    } catch {
      failures.push(`${file}: invalid JSON`)
      continue
    }
    const parsed = parseSafe(CaptureEnvelopeSchema, raw)
    if (!parsed.success) {
      failures.push(`${file}: invalid capture envelope`)
      continue
    }
    const fixture = parsed.value
    const actual = classifyCapturedReply(fixture.response, fixture.status, fixture.kind)
    if (actual !== fixture.expected) {
      failures.push(`${file}: JDE contract drift (expected ${fixture.expected}, got ${actual})`)
      continue
    }
    const key = JSON.stringify([
      fixture.page,
      fixture.orchestration,
      fixture.kind,
      fixture.expected,
    ])
    if (seen.has(key)) {
      failures.push(`${file}: duplicate page, orchestration, kind, and expected outcome`)
      continue
    }
    seen.add(key)
  }

  const checked = seen.size
  if (checked < minCaptures) {
    failures.push(`Expected at least ${minCaptures} JDE captures, found ${checked}`)
  }
  return { checked, failures }
}

function main(): void {
  const args = process.argv.slice(2)
  const directory = args.find((arg) => !arg.startsWith('--'))
  const minFlag = args
    .find((arg) => arg.startsWith('--min-captures='))
    ?.slice('--min-captures='.length)
  const minCaptures = minFlag === undefined ? 0 : Number(minFlag)
  if (!Number.isInteger(minCaptures) || minCaptures < 0) {
    process.stderr.write('--min-captures must be a non-negative integer.\n')
    process.exit(1)
  }
  const { checked, failures } = auditCapturedFixtures(
    directory ? resolve(directory) : resolve('fixtures', 'jde'),
    { minCaptures },
  )
  if (failures.length > 0) {
    process.stderr.write(`${failures.join('\n')}\n`)
    process.exitCode = 1
  } else if (checked === 0) {
    process.stdout.write(
      'JDE contract drift check passed (0 captures available; no live replies verified).\n',
    )
  } else {
    process.stdout.write(`JDE contract drift check passed (${checked} captures verified).\n`)
  }
}

if (import.meta.main) {
  main()
}
