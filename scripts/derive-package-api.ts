import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  derivePackageApiInventory,
  packageApiSummary,
  type PackageApiEntryPoint,
  type PackageApiSummary,
  type PackageApiSymbol,
} from '../e2e/inventory/derive-package-api.ts'

// Regenerates e2e/inventory/package-api.json from committed API Extractor reports across all
// 10 `@tamesystems/*` ecosystem packages. The package API gate derives the inventory live and
// fails when this checked-in snapshot drifts from the committed `.api.md` reports.

export interface DerivedPackageApiFile {
  readonly generatedBy: 'scripts/derive-package-api.ts'
  readonly summary: PackageApiSummary
  readonly packages: readonly string[]
  readonly entryPoints: readonly PackageApiEntryPoint[]
  readonly symbols: readonly PackageApiSymbol[]
}

export function renderPackageApiJson(root = resolve(import.meta.dirname, '..')): string {
  const inventory = derivePackageApiInventory(root)
  const payload: DerivedPackageApiFile = {
    generatedBy: 'scripts/derive-package-api.ts',
    summary: packageApiSummary(inventory),
    packages: inventory.packages,
    entryPoints: inventory.entryPoints,
    symbols: inventory.symbols,
  }
  return `${JSON.stringify(payload, null, 2)}\n`
}

function isMainModule(): boolean {
  if (import.meta.main) {
    return true
  }
  return (
    process.argv[1] !== undefined &&
    resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
  )
}

if (isMainModule()) {
  const root = resolve(import.meta.dirname, '..')
  const checkOnly = process.argv.includes('--check')
  const outPath = resolve(root, 'e2e', 'inventory', 'package-api.json')
  const rendered = renderPackageApiJson(root)
  if (checkOnly) {
    const existing = existsSync(outPath) ? readFileSync(outPath, 'utf8') : ''
    if (existing !== rendered) {
      process.stderr.write(
        'FAIL e2e/inventory/package-api.json is stale. Run `node scripts/derive-package-api.ts`.\n',
      )
      process.exitCode = 1
    } else {
      process.stdout.write('ok  e2e/inventory/package-api.json matches committed .api.md reports\n')
    }
  } else {
    writeFileSync(outPath, rendered, 'utf8')
    const summary = packageApiSummary(derivePackageApiInventory(root))
    process.stdout.write(
      `wrote e2e/inventory/package-api.json (${summary.packages} packages, ${summary.entryPoints} entry points, ${summary.total} symbols: runtime=${summary.runtime}, type=${summary.type})\n`,
    )
  }
}
