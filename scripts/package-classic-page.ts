import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  parseStackTrustManifest,
  renderStackTrustManifestScript,
  type StackTrustManifest,
} from '../packages/rondo-host/src/trust-manifest.ts'
import { formatPackageSummary, packageClassicPage } from '../packages/rondo-packager/src/index.ts'
import {
  applyClassicPageTrustManifest,
  assertDistFreeOfTestSentinels,
  resolveBuildReceiptPath,
  verifyDistDigest,
  writeDistDigest,
} from './check-registry.ts'

// Zips an app's dist/ for Manage Content - Classic Pages > Upload HTML Content.
// Usage: node scripts/package-classic-page.ts [page] [--verify-digest]
//        [--trust-manifest=<path> | --trust-key=<keyId>=<hex> --trust-env=<ENV> ...]
// (defaults to "studio"). A supplied trust manifest is embedded into dist/trust-manifest.js,
// injected into home.html, and covered by the refreshed dist digest receipt.

export type ParsedTrustManifest =
  | { readonly ok: true; readonly manifest?: StackTrustManifest | undefined }
  | { readonly ok: false; readonly error: string }

function readManifestFile(path: string): ParsedTrustManifest {
  let text: string
  try {
    text = readFileSync(resolve(path), 'utf8')
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return { ok: false, error: `Could not read trust manifest "${path}": ${detail}` }
  }
  const parsed = parseStackTrustManifest(text)
  return parsed.ok ? { ok: true, manifest: parsed.manifest } : { ok: false, error: parsed.error }
}

function collectTrustFlags(args: readonly string[]): {
  readonly keys: readonly string[]
  readonly environments: readonly string[]
} {
  const keys = args
    .filter((arg) => arg.startsWith('--trust-key='))
    .map((arg) => arg.slice('--trust-key='.length))
  const environments = args
    .filter((arg) => arg.startsWith('--trust-env='))
    .flatMap((arg) => arg.slice('--trust-env='.length).split(','))
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
  return { keys, environments }
}

function manifestFromFlags(
  keys: readonly string[],
  environments: readonly string[],
): ParsedTrustManifest {
  const publicKeys: Record<string, string> = {}
  for (const rawKey of keys) {
    const separator = rawKey.indexOf('=')
    if (separator <= 0) {
      return { ok: false, error: 'Trust key flags must use --trust-key=<keyId>=<publicKeyHex>.' }
    }
    const keyId = rawKey.slice(0, separator).trim()
    const publicKey = rawKey.slice(separator + 1).trim()
    if (keyId === '') {
      return { ok: false, error: 'Trust key flags require a non-empty key ID.' }
    }
    if (Object.hasOwn(publicKeys, keyId)) {
      return { ok: false, error: `Trust manifest contains duplicate key ID "${keyId}".` }
    }
    publicKeys[keyId] = publicKey
  }
  const parsed = parseStackTrustManifest({
    version: 1,
    publicKeys,
    allowedEnvironments: environments,
  })
  return parsed.ok ? { ok: true, manifest: parsed.manifest } : { ok: false, error: parsed.error }
}

export function parseTrustManifestArgs(
  rawArgs: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): ParsedTrustManifest {
  const args = normalizeCliArgs(rawArgs)
  const manifestFlag = args.find((arg) => arg.startsWith('--trust-manifest='))
  const manifestPath =
    manifestFlag !== undefined
      ? manifestFlag.slice('--trust-manifest='.length).trim()
      : (env['RONDO_TRUST_MANIFEST']?.trim() ?? '')
  const { keys, environments } = collectTrustFlags(args)

  if (manifestPath !== '') {
    if (keys.length > 0 || environments.length > 0) {
      return {
        ok: false,
        error: 'Use either --trust-manifest=<path> or --trust-key/--trust-env flags, not both.',
      }
    }
    return readManifestFile(manifestPath)
  }
  if (keys.length === 0 && environments.length === 0) {
    return { ok: true, manifest: undefined }
  }
  return manifestFromFlags(keys, environments)
}

function normalizeCliArgs(rawArgs: readonly string[]): string[] {
  const valueFlags = new Set(['--trust-manifest', '--trust-key', '--trust-env', '--receipt'])
  const normalized: string[] = []
  for (let index = 0; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index] ?? ''
    const next = rawArgs[index + 1]
    if (valueFlags.has(arg) && next !== undefined && !next.startsWith('--')) {
      normalized.push(`${arg}=${next}`)
      index += 1
    } else {
      normalized.push(arg)
    }
  }
  return normalized
}

function packageWithTrust(options: {
  readonly page: string
  readonly root: string
  readonly distDir: string
  readonly verifyDigestFlag: boolean
  readonly cliArgs: readonly string[]
}): void {
  const { page, root, distDir, verifyDigestFlag, cliArgs } = options
  const receiptPath = resolveBuildReceiptPath(root, page, cliArgs)
  if (verifyDigestFlag) {
    const verified = verifyDistDigest({ rootDir: root, distDir, page, receiptPath })
    process.stdout.write(
      `ok  verified immutable dist/ digest for ${page} (sha256:${verified.digest.slice(0, 12)}, src:${verified.sourceFingerprint.slice(0, 12)})\n`,
    )
  }
  const trust = parseTrustManifestArgs(cliArgs, process.env)
  if (!trust.ok) {
    throw new Error(trust.error)
  }
  if (trust.manifest !== undefined) {
    applyClassicPageTrustManifest(distDir, renderStackTrustManifestScript(trust.manifest))
    const manifest = writeDistDigest(root, distDir, page, receiptPath)
    process.stdout.write(
      `ok  embedded trust manifest in ${page} dist (sha256:${manifest.digest.slice(0, 12)}, keys:${Object.keys(trust.manifest.publicKeys).join(',')})\n`,
    )
  }
  assertDistFreeOfTestSentinels(distDir)
  const result = packageClassicPage({
    page,
    distDir,
    releaseDir: resolve(root, 'release'),
    repoRoot: root,
  })
  process.stdout.write(formatPackageSummary(result))
}

function main(): void {
  const cliArgs = normalizeCliArgs(process.argv.slice(2))
  const page = cliArgs.find((arg) => !arg.startsWith('--')) ?? 'studio'
  const verifyDigestFlag = cliArgs.includes('--verify-digest')
  const distDir = resolve('apps', page, 'dist')
  try {
    packageWithTrust({ page, root: resolve('.'), distDir, verifyDigestFlag, cliArgs })
  } catch (error: unknown) {
    const cause =
      error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : ''
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}${cause}\n`)
    process.exit(1)
  }
}

if (import.meta.main) {
  main()
}
