import { resolve } from 'node:path'

import { formatPackageSummary, packageClassicPage } from '../packages/rondo-packager/src/index.ts'
import { resolveBuildReceiptPath, verifyDistDigest } from './check-registry.ts'

// Zips an app's dist/ for Manage Content - Classic Pages > Upload HTML Content.
// Usage: node scripts/package-classic-page.ts [page] [--verify-digest]  (defaults to "studio")

const cliArgs = process.argv.slice(2)
const page = cliArgs.find((arg) => !arg.startsWith('--')) ?? 'studio'
const verifyDigestFlag = cliArgs.includes('--verify-digest')
const distDir = resolve('apps', page, 'dist')

try {
  if (verifyDigestFlag) {
    const receiptPath = resolveBuildReceiptPath(resolve('.'), page)
    const verified = verifyDistDigest({ rootDir: resolve('.'), distDir, page, receiptPath })
    process.stdout.write(
      `ok  verified immutable dist/ digest for ${page} (sha256:${verified.digest.slice(0, 12)}, src:${verified.sourceFingerprint.slice(0, 12)})\n`,
    )
  }
  const result = packageClassicPage({
    page,
    distDir,
    releaseDir: resolve('release'),
    repoRoot: resolve('.'),
  })
  process.stdout.write(formatPackageSummary(result))
} catch (error: unknown) {
  const cause =
    error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : ''
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}${cause}\n`)
  process.exit(1)
}
