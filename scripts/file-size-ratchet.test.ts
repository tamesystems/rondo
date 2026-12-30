import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import { compareCodePoints } from './oxc-ast.ts'

// R11.14 JSON-driven named-file shrink ratchet.
// Monitors large or decomposed files listed in `docs/verifiability/file-size-ratchet.json` and
// fails if any listed file disappears or grows beyond its committed line ceiling.

interface FileSizeRatchetEntry {
  readonly path: string
  readonly maxLines: number
}

interface FileSizeRatchetManifest {
  readonly version: 1
  readonly note?: string | undefined
  readonly files: readonly FileSizeRatchetEntry[]
}

interface FileSizeRatchetViolation {
  readonly kind: 'missing-file' | 'over-ceiling' | 'invalid-entry'
  readonly path: string
  readonly actualLines?: number | undefined
  readonly maxLines?: number | undefined
  readonly message: string
}

const REPO_ROOT = resolve('.')
const RATCHET_MANIFEST_PATH = join(REPO_ROOT, 'docs', 'verifiability', 'file-size-ratchet.json')
const REQUIRED_MONITORED_FILES = [
  'apps/studio/app/stacks/App.tsx',
  'apps/studio/app/stacks/studio/InspectorParts.tsx',
  'apps/studio/app/stacks/studio/VisualStudio.tsx',
  'packages/rondo-orchestrator/src/FlowCanvas.tsx',
  'packages/rondo-orchestrator/src/OrchestratorStudio.tsx',
  'packages/rondo-stacks/src/StackRenderer.tsx',
  'packages/rondo-stacks/src/blocks/TableBlock.tsx',
  'packages/rondo-stacks/src/session-transactions.ts',
  'packages/rondo-stacks/src/stack-session.ts',
] as const

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rondo-file-size-ratchet-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function countLines(content: string): number {
  if (content.length === 0) {
    return 0
  }
  const normalized = content.replaceAll('\r\n', '\n')
  const withoutTrailing = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
  return withoutTrailing.split('\n').length
}

function parseRatchetEntry(item: unknown): FileSizeRatchetEntry {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    throw new Error('Each entry in file-size-ratchet.json "files" must be an object.')
  }
  const entry = item as Record<string, unknown>
  const path = entry['path']
  const maxLines = entry['maxLines']
  if (
    typeof path !== 'string' ||
    path.trim() === '' ||
    path.includes('\\') ||
    path.includes('..')
  ) {
    throw new Error(`Invalid ratchet path "${String(path)}".`)
  }
  if (typeof maxLines !== 'number' || !Number.isInteger(maxLines) || maxLines < 1) {
    throw new Error(`Invalid maxLines for "${path}": ${String(maxLines)}.`)
  }
  return { path, maxLines }
}

function parseRatchetManifest(raw: unknown): FileSizeRatchetManifest {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('file-size-ratchet.json must be a JSON object.')
  }
  const record = raw as Record<string, unknown>
  if (record['version'] !== 1) {
    throw new Error(`Unsupported file-size-ratchet.json version: ${String(record['version'])}`)
  }
  if (!Array.isArray(record['files']) || record['files'].length === 0) {
    throw new Error('file-size-ratchet.json "files" must be a non-empty array.')
  }
  return {
    version: 1,
    ...(typeof record['note'] === 'string' ? { note: record['note'] } : {}),
    files: record['files'].map(parseRatchetEntry),
  }
}

function evaluateFileSizeRatchet(
  rootDir: string,
  manifest: FileSizeRatchetManifest,
): readonly FileSizeRatchetViolation[] {
  const violations: FileSizeRatchetViolation[] = []
  const seen = new Set<string>()
  for (const entry of manifest.files) {
    if (seen.has(entry.path)) {
      violations.push({
        kind: 'invalid-entry',
        path: entry.path,
        maxLines: entry.maxLines,
        message: `Duplicate ratchet entry for "${entry.path}".`,
      })
      continue
    }
    seen.add(entry.path)
    const absPath = join(rootDir, entry.path)
    if (!existsSync(absPath)) {
      violations.push({
        kind: 'missing-file',
        path: entry.path,
        maxLines: entry.maxLines,
        message: `Monitored file "${entry.path}" does not exist.`,
      })
      continue
    }
    const actualLines = countLines(readFileSync(absPath, 'utf8'))
    if (actualLines > entry.maxLines) {
      violations.push({
        kind: 'over-ceiling',
        path: entry.path,
        actualLines,
        maxLines: entry.maxLines,
        message: `${entry.path} has ${actualLines} lines, exceeding its shrink-ratchet ceiling of ${entry.maxLines}.`,
      })
    }
  }
  return violations
}

describe('R11.14 — JSON-driven named-file shrink ratchet', () => {
  it('commits a sorted manifest covering all required monitored files and passes on the current repository', () => {
    const manifest = parseRatchetManifest(JSON.parse(readFileSync(RATCHET_MANIFEST_PATH, 'utf8')))
    const paths = manifest.files.map((entry) => entry.path)
    expect(paths).toEqual([...paths].sort(compareCodePoints))
    for (const requiredPath of REQUIRED_MONITORED_FILES) {
      expect(paths, `missing monitored file ${requiredPath}`).toContain(requiredPath)
    }
    const violations = evaluateFileSizeRatchet(REPO_ROOT, manifest)
    expect(violations).toEqual([])
  })

  it('fails when a synthetic negative fixture exceeds its line ceiling or is missing', () => {
    const root = makeTempDir()
    const okRel = 'packages/demo/src/ok.ts'
    const grownRel = 'packages/demo/src/grown.ts'
    const missingRel = 'packages/demo/src/missing.ts'

    mkdirSync(dirname(join(root, okRel)), { recursive: true })
    writeFileSync(join(root, okRel), 'line1\nline2\nline3\n', 'utf8')
    writeFileSync(join(root, grownRel), 'line1\nline2\nline3\nline4\n', 'utf8')

    // Exact ceiling and shrinking both pass cleanly.
    expect(
      evaluateFileSizeRatchet(root, {
        version: 1,
        files: [
          { path: okRel, maxLines: 3 },
          { path: grownRel, maxLines: 5 },
        ],
      }),
    ).toEqual([])

    // Growing by 1 line beyond ceiling fails with a clear violation.
    const overViolations = evaluateFileSizeRatchet(root, {
      version: 1,
      files: [{ path: grownRel, maxLines: 3 }],
    })
    expect(overViolations).toHaveLength(1)
    expect(overViolations[0]).toMatchObject({
      kind: 'over-ceiling',
      path: grownRel,
      actualLines: 4,
      maxLines: 3,
    })

    // Missing monitored file fails with a missing-file violation.
    const missingViolations = evaluateFileSizeRatchet(root, {
      version: 1,
      files: [{ path: missingRel, maxLines: 100 }],
    })
    expect(missingViolations).toHaveLength(1)
    expect(missingViolations[0]).toMatchObject({
      kind: 'missing-file',
      path: missingRel,
    })
  })
})
