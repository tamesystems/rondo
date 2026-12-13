#!/usr/bin/env node
import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { auditFixtureDirectory, captureJdeFixtureFile } from './node.ts'
import {
  CAPTURE_ENVIRONMENTS,
  CAPTURE_KINDS,
  type CaptureEnvironment,
  type CaptureKind,
} from './sanitize.ts'

/**
 * Writable output channels injected into `runFixtureCli` for deterministic testing.
 *
 * @public
 */
export interface FixtureCliIo {
  readonly stdout: (text: string) => void
  readonly stderr: (text: string) => void
}

const DEFAULT_IO: FixtureCliIo = {
  stdout: (text) => {
    process.stdout.write(text)
  },
  stderr: (text) => {
    process.stderr.write(text)
  },
}

const USAGE = [
  'Usage:',
  `  jde-fixtures capture --page=<slug> --orchestration=<name> --env=${CAPTURE_ENVIRONMENTS.join('|')} --input=<reply.json> [--out=fixtures/jde] [--kind=${CAPTURE_KINDS.join('|')}] [--status=200]`,
  '  jde-fixtures check-drift [dir] [--min-captures=0]',
  '',
].join('\n')

function flagValue(args: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`
  return args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length)
}

function isCaptureEnvironment(value: string | undefined): value is CaptureEnvironment {
  return value !== undefined && (CAPTURE_ENVIRONMENTS as readonly string[]).includes(value)
}

function isCaptureKind(value: string): value is CaptureKind {
  return (CAPTURE_KINDS as readonly string[]).includes(value)
}

interface ParsedCaptureArgs {
  readonly inputPath: string
  readonly outDir: string
  readonly page: string
  readonly orchestration: string
  readonly environment: CaptureEnvironment
  readonly kind: CaptureKind
  readonly status: number
}

function parseCaptureArgs(args: readonly string[]): ParsedCaptureArgs | undefined {
  const page = flagValue(args, 'page')
  const orchestration = flagValue(args, 'orchestration')
  const env = flagValue(args, 'env')
  const inputPath = flagValue(args, 'input')
  const kindRaw = flagValue(args, 'kind') ?? 'ordinary'
  const status = Number(flagValue(args, 'status') ?? '200')
  const outDir = flagValue(args, 'out') ?? join('fixtures', 'jde')

  if (!page || !orchestration || !inputPath) {
    return undefined
  }
  if (!isCaptureEnvironment(env) || !isCaptureKind(kindRaw)) {
    return undefined
  }
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    return undefined
  }
  return { inputPath, outDir, page, orchestration, environment: env, kind: kindRaw, status }
}

function runCaptureCommand(args: readonly string[], io: FixtureCliIo): number {
  const parsed = parseCaptureArgs(args)
  if (parsed === undefined) {
    io.stderr(USAGE)
    return 1
  }

  try {
    const result = captureJdeFixtureFile(parsed)
    io.stdout(`Saved ${result.outputPath} (${result.fixture.expected})\n`)
    return 0
  } catch (caught: unknown) {
    const message = caught instanceof Error ? caught.message : String(caught)
    io.stderr(`Failed to capture fixture: ${message}\n`)
    return 1
  }
}

function runCheckDriftCommand(args: readonly string[], io: FixtureCliIo): number {
  const directory = args.find((arg) => !arg.startsWith('--')) ?? join('fixtures', 'jde')
  const minRaw = flagValue(args, 'min-captures')
  const minCaptures = minRaw === undefined ? 0 : Number(minRaw)
  if (!Number.isInteger(minCaptures) || minCaptures < 0) {
    io.stderr('--min-captures must be a non-negative integer.\n')
    return 1
  }

  const report = auditFixtureDirectory(directory, { minCaptures })
  if (report.failures.length > 0) {
    io.stderr(`${report.failures.join('\n')}\n`)
    return 1
  }
  if (report.checked === 0) {
    io.stdout('JDE contract drift check passed (0 captures available; no live replies verified).\n')
  } else {
    io.stdout(`JDE contract drift check passed (${report.checked} captures verified).\n`)
  }
  return 0
}

/**
 * Executes the `jde-fixtures` CLI command (`capture` or `check-drift`) and returns the exit code.
 *
 * @public
 */
export function runFixtureCli(args: readonly string[], io: FixtureCliIo = DEFAULT_IO): number {
  const [command, ...rest] = args
  if (command === '--help' || command === '-h') {
    io.stdout(USAGE)
    return 0
  }
  if (command === 'capture') {
    return runCaptureCommand(rest, io)
  }
  if (command === 'check-drift') {
    return runCheckDriftCommand(rest, io)
  }
  io.stderr(USAGE)
  return 1
}

function isInvokedDirectly(): boolean {
  const entry = process.argv[1]
  if (entry === undefined) {
    return false
  }
  const current = fileURLToPath(import.meta.url)
  try {
    return realpathSync(entry) === realpathSync(current)
  } catch {
    return resolve(entry) === resolve(current)
  }
}

if (isInvokedDirectly()) {
  process.exitCode = runFixtureCli(process.argv.slice(2))
}
