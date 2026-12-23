import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { join, relative, resolve } from 'node:path'

import { receiptDir } from './line-state.ts'
import type { Mutant } from './mutation-check.ts'
import { compareCodePoints } from './oxc-ast.ts'
import { createValueDependencyGraph } from './tier0-purity.ts'

export const SAFETY_MUTANT_CACHE_VERSION = 'safety-mutants-v1'

export const GLOBAL_SAFETY_MUTANT_INPUTS = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'vite.config.ts',
  'scripts/mutants.ts',
  'scripts/mutation-check.ts',
  'scripts/mutation-runner.ts',
  'scripts/safety-mutant-cache.ts',
  'scripts/test-locale.ts',
] as const

export interface SafetyMutantCacheEntry {
  readonly inputHash: string
  readonly by: string
  readonly killerFile: string
}

export interface SafetyMutantCache {
  readonly version: typeof SAFETY_MUTANT_CACHE_VERSION
  readonly entries: Record<string, SafetyMutantCacheEntry>
}

const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  '.git',
  '.verifiability-cache',
  '.xstate-test',
])
const SOURCE_FILE_RE = /\.[cm]?[jt]sx?$/
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/

/** Maps a repo-relative path to its workspace package root (e.g. `packages/rondo-stacks`). */
export function workspacePackageOf(file: string): string {
  const normalized = file.replace(/\\/g, '/')
  const parts = normalized.split('/')
  if ((parts[0] === 'packages' || parts[0] === 'apps') && parts[1] !== undefined) {
    return `${parts[0]}/${parts[1]}`
  }
  return parts[0] ?? normalized
}

export function safetyMutantCachePath(rootDir: string): string {
  if (process.env['CI'] === 'true') {
    return resolve(rootDir, '.verifiability-cache', `${SAFETY_MUTANT_CACHE_VERSION}.json`)
  }
  try {
    return join(receiptDir(rootDir), `${SAFETY_MUTANT_CACHE_VERSION}.json`)
  } catch {
    return resolve(rootDir, '.verifiability-cache', `${SAFETY_MUTANT_CACHE_VERSION}.json`)
  }
}

function parseCacheEntry(value: unknown): SafetyMutantCacheEntry | undefined {
  if (value === null || typeof value !== 'object') {
    return undefined
  }
  const rec = value as Record<string, unknown>
  if (
    typeof rec['inputHash'] !== 'string' ||
    typeof rec['by'] !== 'string' ||
    typeof rec['killerFile'] !== 'string'
  ) {
    return undefined
  }
  return { inputHash: rec['inputHash'], by: rec['by'], killerFile: rec['killerFile'] }
}

export function loadSafetyMutantCache(rootDir: string): SafetyMutantCache {
  const empty: SafetyMutantCache = { version: SAFETY_MUTANT_CACHE_VERSION, entries: {} }
  const cachePath = safetyMutantCachePath(rootDir)
  if (!existsSync(cachePath)) {
    return empty
  }
  try {
    const raw = JSON.parse(readFileSync(cachePath, 'utf8')) as Partial<SafetyMutantCache>
    if (
      raw.version !== SAFETY_MUTANT_CACHE_VERSION ||
      raw.entries === null ||
      typeof raw.entries !== 'object'
    ) {
      return empty
    }
    const entries: Record<string, SafetyMutantCacheEntry> = {}
    for (const [name, value] of Object.entries(raw.entries)) {
      const parsed = parseCacheEntry(value)
      if (parsed !== undefined) {
        entries[name] = parsed
      }
    }
    return { version: SAFETY_MUTANT_CACHE_VERSION, entries }
  } catch {
    return empty
  }
}

export function saveSafetyMutantCache(rootDir: string, cache: SafetyMutantCache): void {
  const cachePath = safetyMutantCachePath(rootDir)
  mkdirSync(resolve(cachePath, '..'), { recursive: true })
  const tmpPath = `${cachePath}.tmp.${process.pid}.${Date.now()}`
  writeFileSync(tmpPath, `${JSON.stringify(cache, null, 2)}\n`, 'utf8')
  renameSync(tmpPath, cachePath)
}

export function extractKnownKillers(cache: SafetyMutantCache): ReadonlyMap<string, string> {
  const map = new Map<string, string>()
  for (const [name, entry] of Object.entries(cache.entries)) {
    map.set(name, entry.killerFile)
  }
  return map
}

interface WorkspaceGraph {
  readonly pkgNameToDir: ReadonlyMap<string, string>
  readonly dirToDeps: ReadonlyMap<string, readonly string[]>
}

function buildWorkspaceGraph(rootDir: string): WorkspaceGraph {
  const pkgNameToDir = new Map<string, string>()
  const rawDeps = new Map<string, readonly string[]>()
  for (const group of ['packages', 'apps']) {
    const groupDir = join(rootDir, group)
    if (!existsSync(groupDir)) {
      continue
    }
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue
      }
      const relDir = `${group}/${entry.name}`
      const manifestPath = join(rootDir, relDir, 'package.json')
      if (!existsSync(manifestPath)) {
        continue
      }
      try {
        const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
          readonly name?: unknown
          readonly dependencies?: Readonly<Record<string, unknown>>
          readonly devDependencies?: Readonly<Record<string, unknown>>
        }
        if (typeof parsed.name === 'string') {
          pkgNameToDir.set(parsed.name, relDir)
        }
        const deps = [
          ...Object.keys(parsed.dependencies ?? {}),
          ...Object.keys(parsed.devDependencies ?? {}),
        ]
        rawDeps.set(relDir, deps)
      } catch {
        // Ignore unreadable manifest; package falls back to self-only hashing.
      }
    }
  }
  const dirToDeps = new Map<string, readonly string[]>()
  for (const [dir, depNames] of rawDeps.entries()) {
    const depDirs = depNames
      .map((name) => pkgNameToDir.get(name))
      .filter((depDir): depDir is string => depDir !== undefined && depDir !== dir)
      .sort(compareCodePoints)
    dirToDeps.set(dir, [...new Set(depDirs)])
  }
  return { pkgNameToDir, dirToDeps }
}

function collectTransitivePackages(startPkg: string, graph: WorkspaceGraph): readonly string[] {
  const visited = new Set<string>([startPkg])
  const queue = [startPkg]
  while (queue.length > 0) {
    const current = queue.shift()
    if (current === undefined) {
      break
    }
    for (const dep of graph.dirToDeps.get(current) ?? []) {
      if (!visited.has(dep)) {
        visited.add(dep)
        queue.push(dep)
      }
    }
  }
  return [...visited].sort(compareCodePoints)
}

function listNonTestSourceFiles(rootDir: string, relDir: string): readonly string[] {
  const absDir = join(rootDir, relDir)
  if (!existsSync(absDir)) {
    return []
  }
  const out: string[] = []
  const stack = [absDir]
  while (stack.length > 0) {
    const dir = stack.pop()
    if (dir === undefined) {
      break
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue
      }
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) {
        stack.push(abs)
        continue
      }
      if (entry.isFile() && SOURCE_FILE_RE.test(entry.name) && !TEST_FILE_RE.test(entry.name)) {
        out.push(relative(rootDir, abs).replace(/\\/g, '/'))
      }
    }
  }
  return out.sort(compareCodePoints)
}

export interface SafetyMutantHasher {
  computeInputHash(mutant: Mutant, killerFile: string): string | undefined
}

export function createSafetyMutantHasher(rootDir: string): SafetyMutantHasher {
  const graph = buildWorkspaceGraph(rootDir)
  const depGraph = createValueDependencyGraph(rootDir)
  const fileHashCache = new Map<string, string | null>()
  const pkgProdHashCache = new Map<string, string>()

  const hashFile = (relPath: string): string | null => {
    const cached = fileHashCache.get(relPath)
    if (cached !== undefined) {
      return cached
    }
    const abs = join(rootDir, relPath)
    if (!existsSync(abs)) {
      fileHashCache.set(relPath, null)
      return null
    }
    const digest = createHash('sha256').update(readFileSync(abs)).digest('hex')
    fileHashCache.set(relPath, digest)
    return digest
  }

  const globalHasher = createHash('sha256').update(SAFETY_MUTANT_CACHE_VERSION)
  for (const rel of GLOBAL_SAFETY_MUTANT_INPUTS) {
    globalHasher.update(`\0${rel}\0${hashFile(rel) ?? 'MISSING'}`)
  }
  const globalHash = globalHasher.digest('hex')

  const hashPackageProd = (pkgDir: string): string => {
    const cached = pkgProdHashCache.get(pkgDir)
    if (cached !== undefined) {
      return cached
    }
    const h = createHash('sha256').update(pkgDir)
    for (const file of listNonTestSourceFiles(rootDir, pkgDir)) {
      h.update(`\0${file}\0${hashFile(file) ?? 'MISSING'}`)
    }
    const digest = h.digest('hex')
    pkgProdHashCache.set(pkgDir, digest)
    return digest
  }

  const resolveClosureFiles = (
    targetFile: string,
    killerFile: string,
  ): readonly string[] | null => {
    const targetClosure = depGraph.getValueClosure(targetFile)
    const killerClosure = depGraph.getValueClosure(killerFile)
    const clean =
      targetClosure.unresolved.length === 0 &&
      targetClosure.parseErrors.length === 0 &&
      targetClosure.missingFiles.length === 0 &&
      killerClosure.unresolved.length === 0 &&
      killerClosure.parseErrors.length === 0 &&
      killerClosure.missingFiles.length === 0
    if (!clean) {
      return null
    }
    return [...new Set([...targetClosure.files, ...killerClosure.files])].sort(compareCodePoints)
  }

  return {
    computeInputHash(mutant: Mutant, killerFile: string): string | undefined {
      const targetHash = hashFile(mutant.file)
      const killerHash = hashFile(killerFile)
      if (targetHash === null || killerHash === null) {
        return undefined
      }
      const h = createHash('sha256')
      h.update(globalHash)
      h.update(
        JSON.stringify({
          name: mutant.name,
          file: mutant.file,
          find: mutant.find,
          replace: mutant.replace,
          equivalent: mutant.equivalent ?? null,
          crashes: mutant.crashes ?? null,
        }),
      )
      h.update(`\0target:${mutant.file}:${targetHash}`)
      h.update(`\0killer:${killerFile}:${killerHash}`)
      const closureFiles = resolveClosureFiles(mutant.file, killerFile)
      if (closureFiles !== null) {
        for (const file of closureFiles) {
          h.update(`\0dep:${file}:${hashFile(file) ?? 'MISSING'}`)
        }
      } else {
        const pkgs = new Set<string>([
          ...collectTransitivePackages(workspacePackageOf(mutant.file), graph),
          ...collectTransitivePackages(workspacePackageOf(killerFile), graph),
        ])
        for (const pkg of [...pkgs].sort(compareCodePoints)) {
          h.update(`\0pkg:${pkg}:${hashPackageProd(pkg)}`)
        }
      }
      return h.digest('hex')
    },
  }
}
