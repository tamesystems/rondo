import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  checkProductionConfig,
  formatPackageSummary,
  packageClassicPage,
} from './package-classic-page.ts'
import { validateClassicPageDirectory } from './classic-page.ts'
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

  function emptyBuild() {
    const root = makeTempDir('jde-final-inventory-')
    const distDir = join(root, 'dist')
    mkdirSync(distDir)
    writeFileSync(join(distDir, 'home.html'), '')
    return { distDir, releaseDir: join(root, 'release'), page: 'orders', version: '1.0.0' }
  }

  it.each([
    [{ maxTotalBytes: 0, allowedExtensions: ['html'] }, /exceeds limit of 0 bytes/],
    [{ allowedExtensions: ['html'] }, /trust-manifest.js/],
  ] as const)('checks injected bytes against %j', (limits, message) => {
    expect(() =>
      packageClassicPage({ ...emptyBuild(), ...limits, trustManifestScript: 'pinned()' }),
    ).toThrow(message)
  })

  it('accepts a replaced manifest at the exact final budget', () => {
    const options = emptyBuild()
    writeFileSync(join(options.distDir, 'trust-manifest.js'), ' '.repeat(500))
    const script = 'pinned()'
    const html = '<script src="./trust-manifest.js"></script>\n'
    const result = packageClassicPage({
      ...options,
      trustManifestScript: script,
      maxTotalBytes: Buffer.byteLength(html + script),
    })
    expect(
      readZipEntries(readFileSync(result.zipPath)).map((entry) =>
        Buffer.from(entry.data).toString(),
      ),
    ).toEqual([html, script])
  })

  it('rejects linked assets in both directory validation and packaging', () => {
    const options = emptyBuild()
    const source = join(options.distDir, '..', 'sibling.js')
    writeFileSync(source, 'sibling')
    symlinkSync(source, join(options.distDir, 'app.js'))
    expect
      .soft(validateClassicPageDirectory(options.distDir).problems.join(' '))
      .toMatch(/app.js.*symbolic link/)
    expect(() => packageClassicPage(options)).toThrow(/app.js.*symbolic link/)
  })

  it('rejects literal POSIX backslashes without confusing them with directories', () => {
    if (process.platform === 'win32') {
      return
    }
    const options = emptyBuild()
    mkdirSync(join(options.distDir, 'a'))
    writeFileSync(join(options.distDir, 'a', 'b.js'), 'nested')
    writeFileSync(join(options.distDir, 'a\\b.js'), 'literal')
    expect.soft(validateClassicPageDirectory(options.distDir).ok).toBe(false)
    expect(() => packageClassicPage(options)).toThrow(/relative/)
  })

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

  it('requires the build to emit home.html in the designated output', () => {
    const appDir = mkdtempSync(join(tmpdir(), 'jde-classic-cfg-empty-'))
    dirs.push(appDir)
    const script = join(appDir, 'build.mjs')
    writeFileSync(script, '')
    expect(() =>
      checkProductionConfig({
        appDir,
        buildCommand: [process.execPath, script],
        sentinels: ['dev-only'],
        env: {},
      }),
    ).toThrow(/home.html/)
  })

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
