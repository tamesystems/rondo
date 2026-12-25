import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import {
  CAPTURE_ENVIRONMENTS,
  CAPTURE_KINDS,
  classifyCapturedReply,
  type CaptureEnvironment,
  type CaptureKind,
  type CapturedFixture,
} from './check-jde-drift.ts'

// Sanitizes a captured JDE AIS JSON reply (stripping credentials, tokens, emails, and personal IDs)
// and saves a replayable fixture under `fixtures/jde/` verified by `pnpm check:jde-drift`.
//
// Usage:
//   pnpm capture:jde --page=stacks --orchestration=ORCH --env=JDV920 --input=reply.json [--kind=ordinary|grouped] [--status=200]

const SENSITIVE_KEY =
  /(?:PASSWORD|PASSWD|SECRET|TOKEN|AUTHORIZATION|COOKIE|USERNAME|USERID|WORKSTNID|WORKSTATION(?:ID)?|CLOCK(?:NO|NUM(?:BER)?)|EMPLOYEE(?:ID|NUMBER|NUM)?|EMPID|EMAIL|DEVICENAME|ADDRESSNUMBER|ABNUMBER|AN8|SSN|ALPH|TORG|USER|UPMJ|JASHOST|DEFAULTJASSERVER|HOSTNAME|MACHINENAME|SERVERHOST|EXEHOST)$/i

const EXACT_SENSITIVE_KEY = /^(?:RID|JOBN)$/i

const PRIVATE_TEXT =
  /\b(?:Bearer\s+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?<![?&])(?:user(?:name|[ _]id)?|clock(?:[ _]number)?|employee(?:[ _]id)?|password|token|secret)\s*[:=#]\s*[^,;&\s]+)/gi

const URL_ORIGIN = /\bhttps?:\/\/(?!ais\.example\.com\b)[^/\s"']+/gi
const URL_QUERY_SECRET = /([?&](?:token|deviceName|password|secret|rid)=)[^&#\s"']+/gi

function isSensitiveKey(name: string): boolean {
  const normalized = name.replace(/\s*\[[^\]]+\]\s*$/, '').replaceAll(/[^a-z0-9]/gi, '')
  return EXACT_SENSITIVE_KEY.test(normalized) || SENSITIVE_KEY.test(normalized)
}

function redactValue(entry: unknown): unknown {
  return typeof entry === 'number' ? 0 : '[REDACTED]'
}

/** Recursively redacts sensitive field names, name/value AIS input tuples, and inline secrets/PII. */
export function sanitizeJdePayload(value: unknown): unknown {
  if (typeof value === 'string') {
    return value
      .replaceAll(URL_QUERY_SECRET, '$1[REDACTED]')
      .replaceAll(URL_ORIGIN, 'https://ais.example.com')
      .replaceAll(PRIVATE_TEXT, '[REDACTED]')
  }
  if (Array.isArray(value)) {
    return value.map(sanitizeJdePayload)
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  const record = value as Record<string, unknown>
  const isSensitiveTuple = typeof record.name === 'string' && isSensitiveKey(record.name)
  return Object.fromEntries(
    Object.entries(record).map(([key, entry]) => [
      key,
      isSensitiveKey(key) || (isSensitiveTuple && key === 'value')
        ? redactValue(entry)
        : sanitizeJdePayload(entry),
    ]),
  )
}

export interface CaptureOptions {
  readonly page: string
  readonly orchestration: string
  readonly environment: CaptureEnvironment
  readonly kind?: CaptureKind
  readonly status?: number
  readonly response: unknown
  readonly capturedAt?: string
}

export function buildCapturedFixture(options: CaptureOptions): CapturedFixture {
  const kind = options.kind ?? 'ordinary'
  const status = options.status ?? 200
  const response = sanitizeJdePayload(options.response)
  const expected = classifyCapturedReply(response, status, kind)
  return {
    page: options.page,
    orchestration: options.orchestration,
    kind,
    expected,
    status,
    capturedAt: options.capturedAt ?? new Date().toISOString(),
    environment: options.environment,
    response,
  }
}

export function fixtureFilename(fixture: CapturedFixture): string {
  const clean = (value: string) => value.toLowerCase().replaceAll(/[^a-z0-9-]+/g, '-')
  return `${clean(fixture.page)}--${clean(fixture.orchestration)}--${fixture.kind}--${fixture.expected}.json`
}

function flagValue(args: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`
  return args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length)
}

function main(): void {
  const args = process.argv.slice(2)
  const page = flagValue(args, 'page')
  const orchestration = flagValue(args, 'orchestration')
  const env = flagValue(args, 'env') as CaptureEnvironment | undefined
  const input = flagValue(args, 'input')
  const kind = (flagValue(args, 'kind') ?? 'ordinary') as CaptureKind
  const status = Number(flagValue(args, 'status') ?? '200')
  const outDir = resolve(flagValue(args, 'out') ?? join('fixtures', 'jde'))

  if (
    !page ||
    !orchestration ||
    !input ||
    env === undefined ||
    !CAPTURE_ENVIRONMENTS.includes(env) ||
    !CAPTURE_KINDS.includes(kind) ||
    !Number.isInteger(status)
  ) {
    process.stderr.write(
      'Usage: pnpm capture:jde --page=<slug> --orchestration=<name> --env=STAGING|JDV920|PY920|DV920 --input=<reply.json> [--kind=ordinary|grouped] [--status=200]\n',
    )
    process.exit(1)
  }

  const raw: unknown = JSON.parse(readFileSync(resolve(input), 'utf8'))
  const fixture = buildCapturedFixture({
    page,
    orchestration,
    environment: env,
    kind,
    status,
    response: raw,
  })
  mkdirSync(outDir, { recursive: true })
  const target = join(outDir, fixtureFilename(fixture))
  writeFileSync(target, `${JSON.stringify(fixture, null, 2)}\n`)
  process.stdout.write(`Saved ${target} (${fixture.expected})\n`)
}

if (import.meta.main) {
  main()
}
