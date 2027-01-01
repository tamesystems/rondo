import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import type { EcosystemPackageManifest } from './api-report.ts'
import { checkGzipBudget, needsWindowsShell } from './verify-tarballs.ts'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function makePackedFixture(files: Readonly<Record<string, string>>): {
  readonly packageDir: string
  readonly manifest: EcosystemPackageManifest
  readonly totalGzipBytes: number
} {
  const packageDir = mkdtempSync(join(tmpdir(), 'verify-tarballs-test-'))
  tempDirs.push(packageDir)
  let totalGzipBytes = 0
  for (const [relativePath, content] of Object.entries(files)) {
    const absolutePath = join(packageDir, relativePath)
    mkdirSync(dirname(absolutePath), { recursive: true })
    writeFileSync(absolutePath, content)
    totalGzipBytes += gzipSync(Buffer.from(content)).byteLength
  }
  return {
    packageDir,
    manifest: {
      name: '@tamesystems/jde-wire',
      publishConfig: {
        exports: {
          '.': {
            types: './dist/index.d.mts',
            default: './dist/index.mjs',
          },
        },
      },
    },
    totalGzipBytes,
  }
}

function deterministicPayload(length: number): string {
  let seed = 0x12345678
  let payload = ''
  for (let index = 0; index < length; index += 1) {
    seed = (seed * 1_664_525 + 1_013_904_223) >>> 0
    payload += String.fromCharCode(33 + (seed % 90))
  }
  return payload
}

describe('packed static-closure gzip budget', () => {
  it('passes a clean packed fixture that imports transitive and shared chunks', () => {
    const { packageDir, manifest, totalGzipBytes } = makePackedFixture({
      'dist/index.mjs':
        'import { left } from "./chunks/left.mjs"\nimport { right } from "./chunks/right.mjs"\nexport const value = left + right\n',
      'dist/chunks/left.mjs':
        'import { shared } from "./shared.mjs"\nimport { deep } from "./nested/deep.mjs"\nexport const left = shared + deep\n',
      'dist/chunks/right.mjs':
        'import { shared } from "./shared.mjs"\nexport const right = shared + "right"\n',
      'dist/chunks/shared.mjs': 'export const shared = "shared payload"\n',
      'dist/chunks/nested/deep.mjs': 'export const deep = "deep payload"\n',
    })

    expect(
      checkGzipBudget(packageDir, manifest, { [manifest.name]: totalGzipBytes }),
    ).toBeUndefined()
  })

  it('counts a shared chunk once across every importer', () => {
    const { packageDir, manifest, totalGzipBytes } = makePackedFixture({
      'dist/index.mjs':
        'import { left } from "./chunks/left.mjs"\nimport { right } from "./chunks/right.mjs"\nexport const value = left + right\n',
      'dist/chunks/left.mjs':
        'import { shared } from "./shared.mjs"\nexport const left = shared + "left"\n',
      'dist/chunks/right.mjs':
        'import { shared } from "./shared.mjs"\nexport const right = shared + "right"\n',
      'dist/chunks/shared.mjs': `export const shared = ${JSON.stringify(deterministicPayload(512))}\n`,
    })

    expect(
      checkGzipBudget(packageDir, manifest, { [manifest.name]: totalGzipBytes }),
    ).toBeUndefined()
    const failure = checkGzipBudget(packageDir, manifest, {
      [manifest.name]: totalGzipBytes - 1,
    })
    expect(failure).toContain(
      `gzipped static bundle ${totalGzipBytes} B exceeds budget ${totalGzipBytes - 1} B`,
    )
    expect(failure?.match(/dist\/chunks\/shared\.mjs/g)).toHaveLength(1)
  })

  it('fails when a referenced chunk is missing', () => {
    const { packageDir, manifest } = makePackedFixture({
      'dist/index.mjs':
        'import { missing } from "./chunks/missing.mjs"\nexport const value = missing\n',
    })

    expect(checkGzipBudget(packageDir, manifest, { [manifest.name]: 1_000_000 })).toMatch(
      /missing referenced chunk dist\/chunks\/missing\.mjs imported by dist\/index\.mjs/,
    )
  })

  it('fails an oversized chunk and names every file with its gzip size', () => {
    const rootSource = 'import { big } from "./chunks/big.mjs"\nexport const value = big\n'
    const chunkSource = `export const big = ${JSON.stringify(deterministicPayload(2_000))}\n`
    const { packageDir, manifest, totalGzipBytes } = makePackedFixture({
      'dist/index.mjs': rootSource,
      'dist/chunks/big.mjs': chunkSource,
    })
    const rootGzipBytes = gzipSync(Buffer.from(rootSource)).byteLength
    const chunkGzipBytes = gzipSync(Buffer.from(chunkSource)).byteLength
    const budget = rootGzipBytes + 1

    expect(totalGzipBytes).toBe(rootGzipBytes + chunkGzipBytes)
    expect(chunkGzipBytes).toBeGreaterThan(1)
    const failure = checkGzipBudget(packageDir, manifest, { [manifest.name]: budget })
    expect(failure).toContain(
      `gzipped static bundle ${totalGzipBytes} B exceeds budget ${budget} B`,
    )
    expect(failure).toContain(`dist/index.mjs (${rootGzipBytes} B gz)`)
    expect(failure).toContain(`dist/chunks/big.mjs (${chunkGzipBytes} B gz)`)
  })
})

describe('needsWindowsShell (Windows inline-script argument safety)', () => {
  it('bypasses cmd.exe for node.exe / process.execPath on win32 so -e scripts are not split on spaces', () => {
    expect(needsWindowsShell(process.execPath, 'win32')).toBe(false)
    expect(needsWindowsShell('C:\\Program Files\\nodejs\\node.exe', 'win32')).toBe(false)
    expect(needsWindowsShell('C:\\Node\\NODE.EXE', 'win32')).toBe(false)
  })

  it('uses cmd.exe for .cmd shims and bare pnpm on win32, and never on POSIX', () => {
    expect(needsWindowsShell('pnpm', 'win32')).toBe(true)
    expect(needsWindowsShell('D:\\repo\\node_modules\\.bin\\tsc.cmd', 'win32')).toBe(true)
    expect(needsWindowsShell('D:\\repo\\node_modules\\.bin\\vp.cmd', 'win32')).toBe(true)
    expect(needsWindowsShell('pnpm', 'linux')).toBe(false)
    expect(needsWindowsShell('pnpm', 'darwin')).toBe(false)
  })
})
