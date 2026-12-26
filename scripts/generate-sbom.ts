import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseAllDocuments } from 'yaml'

export interface SbomComponent {
  readonly type: 'library' | 'application'
  readonly name: string
  readonly version: string
  readonly purl: string
  readonly scope?: 'required' | 'optional' | undefined
}

export interface CycloneDxSbom {
  readonly bomFormat: 'CycloneDX'
  readonly specVersion: '1.5'
  readonly version: 1
  readonly metadata: {
    readonly component: {
      readonly type: 'application'
      readonly name: string
      readonly version: string
    }
    readonly lockfileSha256: string
  }
  readonly components: readonly SbomComponent[]
}

function toPurl(name: string, version: string): string {
  const encoded = name.startsWith('@') ? name.replace('@', '%40') : name
  return `pkg:npm/${encoded}@${version}`
}

function parseLockfilePackageKey(
  key: string,
): { readonly name: string; readonly version: string } | undefined {
  const clean = key.split('(')[0]?.trim() ?? ''
  if (clean === '') {
    return undefined
  }
  const lastAt = clean.lastIndexOf('@')
  if (lastAt <= 0) {
    return undefined
  }
  const name = clean.slice(0, lastAt)
  const version = clean.slice(lastAt + 1)
  if (name === '' || version === '') {
    return undefined
  }
  return { name, version }
}

function readWorkspaceComponents(root: string): SbomComponent[] {
  const out: SbomComponent[] = []
  for (const dir of ['packages', 'apps']) {
    const base = join(root, dir)
    if (!existsSync(base)) {
      continue
    }
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue
      }
      const pkgPath = join(base, entry.name, 'package.json')
      if (!existsSync(pkgPath)) {
        continue
      }
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: string; version?: string }
      if (typeof pkg.name === 'string' && pkg.name.trim() !== '') {
        const version = pkg.version?.trim() || '0.0.0'
        out.push({
          type: dir === 'apps' ? 'application' : 'library',
          name: pkg.name,
          version,
          purl: toPurl(pkg.name, version),
        })
      }
    }
  }
  return out
}

function collectLockfileComponents(lockText: string, seen: Map<string, SbomComponent>): void {
  if (lockText === '') {
    return
  }
  for (const doc of parseAllDocuments(lockText)) {
    const parsed = doc.toJSON() as { readonly packages?: Record<string, unknown> } | null
    for (const key of Object.keys(parsed?.packages ?? {})) {
      const info = parseLockfilePackageKey(key)
      if (!info) {
        continue
      }
      const purl = toPurl(info.name, info.version)
      if (!seen.has(purl)) {
        seen.set(purl, {
          type: 'library',
          name: info.name,
          version: info.version,
          purl,
          scope: 'required',
        })
      }
    }
  }
}

/** Generates a deterministic CycloneDX 1.5 JSON SBOM from `pnpm-lock.yaml` and workspace packages. */
export function generateCycloneDxSbom(root = resolve('.')): CycloneDxSbom {
  const lockPath = join(root, 'pnpm-lock.yaml')
  const lockText = existsSync(lockPath) ? readFileSync(lockPath, 'utf8') : ''
  const lockfileSha256 = createHash('sha256').update(lockText, 'utf8').digest('hex')
  const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    name?: string
    version?: string
  }

  const seen = new Map<string, SbomComponent>()
  for (const ws of readWorkspaceComponents(root)) {
    seen.set(ws.purl, ws)
  }
  collectLockfileComponents(lockText, seen)

  const components = [...seen.values()].sort((a, b) => a.purl.localeCompare(b.purl))
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    metadata: {
      component: {
        type: 'application',
        name: rootPkg.name ?? 'e1-pages',
        version: rootPkg.version ?? '0.0.0',
      },
      lockfileSha256,
    },
    components,
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outFlag = process.argv.slice(2).find((arg) => arg.startsWith('--out='))
  const outPath = resolve(outFlag ? outFlag.slice('--out='.length) : 'release/sbom.cdx.json')
  const sbom = generateCycloneDxSbom(resolve('.'))
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, `${JSON.stringify(sbom, null, 2)}\n`, 'utf8')
  process.stdout.write(
    `Generated CycloneDX 1.5 SBOM (${sbom.components.length} components) -> ${outPath}\n`,
  )
}
