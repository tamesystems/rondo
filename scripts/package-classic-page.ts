import { resolve } from 'node:path'

import { formatPackageSummary, packageClassicPage } from '../packages/rondo-packager/src/index.ts'

// Zips an app's dist/ for Manage Content - Classic Pages > Upload HTML Content.
// Usage: node scripts/package-classic-page.ts [page]  (defaults to "studio")

const page = process.argv[2] ?? 'studio'

try {
  const result = packageClassicPage({
    page,
    distDir: resolve('apps', page, 'dist'),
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
