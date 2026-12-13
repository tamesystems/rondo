import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

import { findEcosystemPackageDirs, type EcosystemPackageManifest } from './api-report.ts'

// Packs all `@tamesystems/*` ecosystem packages into `release/packages/*.tgz` and writes a
// deterministic `manifest.json` with SHA-256 checksums and byte sizes for cross-repo or npm release.

const REPO_ROOT = resolve(import.meta.dirname, '..')
const OUT_DIR = resolve(REPO_ROOT, 'release', 'packages')
const PNPM_BIN = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'

interface PackedPackageRecord {
  readonly name: string
  readonly version: string
  readonly tarball: string
  readonly bytes: number
  readonly sha256: string
}

function packOne(packageDir: string, outDir: string): PackedPackageRecord {
  const manifest = JSON.parse(
    readFileSync(join(packageDir, 'package.json'), 'utf8'),
  ) as EcosystemPackageManifest & { readonly version: string }
  const out = execFileSync(PNPM_BIN, ['pack', '--pack-destination', outDir], {
    cwd: packageDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const tgzPath = out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.endsWith('.tgz'))
    .at(-1)
  if (tgzPath === undefined || !existsSync(tgzPath)) {
    throw new Error(`pnpm pack failed for ${manifest.name}`)
  }
  const bytes = readFileSync(tgzPath)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  return {
    name: manifest.name,
    version: manifest.version,
    tarball: basename(tgzPath),
    bytes: bytes.byteLength,
    sha256,
  }
}

function main(): void {
  mkdirSync(OUT_DIR, { recursive: true })
  const dirs = findEcosystemPackageDirs(resolve(REPO_ROOT, 'packages'))
  const records: PackedPackageRecord[] = []
  for (const dir of dirs) {
    const manifest = JSON.parse(
      readFileSync(join(dir, 'package.json'), 'utf8'),
    ) as EcosystemPackageManifest & { readonly version: string; readonly private?: boolean }
    if (manifest.private === true) {
      process.stdout.write(
        `Skipping private/gated package ${manifest.name}@${manifest.version} (not released)\n`,
      )
      continue
    }
    if (!existsSync(join(dir, 'dist'))) {
      throw new Error(`Missing dist/ in ${dir} — run pnpm run ecosystem:build first`)
    }
    const record = packOne(dir, OUT_DIR)
    records.push(record)
    process.stdout.write(
      `Packed ${record.name}@${record.version} -> ${record.tarball} (${record.bytes} B)\n`,
    )
  }
  writeFileSync(
    join(OUT_DIR, 'manifest.json'),
    `${JSON.stringify({ packages: records }, null, 2)}\n`,
  )
  process.stdout.write(`Wrote release/packages/manifest.json (${records.length} packages)\n`)
}

if (import.meta.main) {
  main()
}
