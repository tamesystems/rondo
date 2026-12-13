import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  checkProductionConfig,
  formatPackageSummary,
  packageClassicPage,
} from './package-classic-page.ts'
import { readZipEntries } from './zip.ts'

describe('packageClassicPage', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }

  it('packages a vanilla HTML/CSS/JS build into a verified Classic Page zip', () => {
    const root = makeTempDir('jde-classic-pkg-')
    const distDir = join(root, 'dist')
    const releaseDir = join(root, 'release')
    mkdirSync(join(distDir, 'assets'), { recursive: true })
    writeFileSync(
      join(distDir, 'home.html'),
      '<!doctype html><html><head><meta name="orders-version" content="1.4.2"></head><body><h1>Orders</h1></body></html>',
    )
    writeFileSync(join(distDir, 'assets', 'app.css'), 'body { margin: 0; }')
    writeFileSync(join(distDir, 'assets', 'app.js'), 'window.top?.getUserId?.()')

    const result = packageClassicPage({ page: 'orders', distDir, releaseDir })
    expect(result.version).toBe('1.4.2')
    expect(result.fileCount).toBe(3)
    expect(result.saved).toBe('written')
    expect(result.zipPath).toBe(join(releaseDir, 'orders-classic-page-1_4_2.zip'))

    const entries = readZipEntries(readFileSync(result.zipPath))
    expect(entries.map((entry) => entry.path)).toEqual([
      'assets/app.css',
      'assets/app.js',
      'home.html',
    ])

    const secondRun = packageClassicPage({ page: 'orders', distDir, releaseDir })
    expect(secondRun.saved).toBe('unchanged')
    expect(formatPackageSummary(secondRun, root)).toContain('already there and identical')
  })

  it('accepts an explicit version override when home.html has no meta tag', () => {
    const root = makeTempDir('jde-classic-explicit-')
    const distDir = join(root, 'dist')
    const releaseDir = join(root, 'release')
    mkdirSync(distDir, { recursive: true })
    writeFileSync(join(distDir, 'home.html'), '<!doctype html><p>Vanilla</p>')

    const result = packageClassicPage({
      page: 'vanilla',
      distDir,
      releaseDir,
      version: '0.2.0',
    })
    expect(result.version).toBe('0.2.0')
    expect(result.fileCount).toBe(1)
  })

  it('refuses builds that fail Oracle Classic Page rules', () => {
    const root = makeTempDir('jde-classic-bad-')
    const distDir = join(root, 'dist')
    const releaseDir = join(root, 'release')
    mkdirSync(distDir, { recursive: true })
    writeFileSync(join(distDir, 'index.html'), '<!doctype html>')

    expect(() =>
      packageClassicPage({ page: 'broken', distDir, releaseDir, version: '1.0.0' }),
    ).toThrow(/EnterpriseOne would reject this build/)
  })
})

describe('checkProductionConfig', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeBuildScript(appDir: string, leakEnvVar: boolean): string {
    const scriptPath = join(appDir, 'fake-build.mjs')
    const source = [
      "import { mkdirSync, writeFileSync } from 'node:fs'",
      "import { join } from 'node:path'",
      "const idx = process.argv.indexOf('--outDir')",
      'const outDir = process.argv[idx + 1]',
      'mkdirSync(outDir, { recursive: true })',
      leakEnvVar
        ? "writeFileSync(join(outDir, 'home.html'), 'SECRET=' + (process.env.DEV_ONLY_SECRET ?? ''))"
        : "writeFileSync(join(outDir, 'home.html'), '<!doctype html><p>Clean build</p>')",
    ].join('\n')
    writeFileSync(scriptPath, source)
    return scriptPath
  }

  it('passes when no dev sentinels reach emitted assets', () => {
    const appDir = mkdtempSync(join(tmpdir(), 'jde-classic-cfg-ok-'))
    dirs.push(appDir)
    const scriptPath = makeBuildScript(appDir, false)

    expect(() =>
      checkProductionConfig({
        appDir,
        buildCommand: [process.execPath, scriptPath],
        sentinels: ['SENTINEL_SECRET_999'],
        env: { DEV_ONLY_SECRET: 'SENTINEL_SECRET_999' },
      }),
    ).not.toThrow()
  })

  it('throws when a dev sentinel leaks into production output', () => {
    const appDir = mkdtempSync(join(tmpdir(), 'jde-classic-cfg-leak-'))
    dirs.push(appDir)
    const scriptPath = makeBuildScript(appDir, true)

    expect(() =>
      checkProductionConfig({
        appDir,
        buildCommand: [process.execPath, scriptPath],
        sentinels: ['SENTINEL_SECRET_999'],
        env: { DEV_ONLY_SECRET: 'SENTINEL_SECRET_999' },
      }),
    ).toThrow(/Development settings reached a production asset/)
  })
})
