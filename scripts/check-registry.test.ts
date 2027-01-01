import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { parse } from 'yaml'

import {
  BUILD_RECEIPT_ENV_VAR,
  FORBIDDEN_PRODUCTION_DIST_SENTINELS,
  StepExecutionError,
  assertDistFreeOfTestSentinels,
  assertProductionDistsFreeOfTestSentinels,
  buildCheckCatalog,
  computeDistDigest,
  createInvocationReceiptPath,
  executeProfile,
  getProfileSteps,
  getReleaseSteps,
  readDistDigest,
  resolveBuildReceiptPath,
  resolveUnitTestOrder,
  resolveUnitTestWorkers,
  TEST_SEED_ENV_VAR,
  timingsRecordPath,
  verifyDistDigest,
  writeDistDigest,
  type TimingRecord,
} from './check-registry.ts'

const tempDirs: string[] = []
const initialBuildReceipt = process.env[BUILD_RECEIPT_ENV_VAR]

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'e1-pages-registry-test-'))
  tempDirs.push(dir)
  return dir
}

beforeEach(() => {
  delete process.env[BUILD_RECEIPT_ENV_VAR]
})

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  if (initialBuildReceipt === undefined) {
    delete process.env[BUILD_RECEIPT_ENV_VAR]
  } else {
    process.env[BUILD_RECEIPT_ENV_VAR] = initialBuildReceipt
  }
})

describe('unified executable check registry', () => {
  it('ensures release checks include every verify step plus both handcrafted and Tier-0 AST mutation ratchets', () => {
    const root = '/repo'
    const verifyIds = getProfileSteps('verify', root).map((s) => s.id)
    expect(verifyIds).toContain('browser-tests')
    expect(verifyIds.indexOf('browser-tests')).toBe(verifyIds.indexOf('unit-tests') + 1)
    expect(verifyIds).toContain('contracts-check')
    expect(verifyIds).toContain('e2e')
    expect(verifyIds).toContain('inventory-gate')
    expect(verifyIds.indexOf('inventory-gate')).toBe(verifyIds.indexOf('e2e') + 1)
    expect(verifyIds).toContain('dist-sentinels')
    expect(verifyIds.indexOf('dist-sentinels')).toBe(verifyIds.indexOf('inventory-gate') + 1)
    expect(verifyIds).toContain('package-api-gate')
    expect(verifyIds.indexOf('package-api-gate')).toBe(verifyIds.indexOf('dist-sentinels') + 1)
    expect(verifyIds.indexOf('guarantee-evidence')).toBe(verifyIds.indexOf('package-api-gate') + 1)
    expect(verifyIds).toContain('guarantee-evidence')
    expect(verifyIds).toContain('confidence-report')
    expect(verifyIds.indexOf('confidence-report')).toBe(verifyIds.indexOf('guarantee-evidence') + 1)
    const release = getReleaseSteps(root)
    const releaseCheckIds = release.checks.map((s) => s.id)
    for (const id of verifyIds) {
      expect(releaseCheckIds).toContain(id)
    }
    expect(releaseCheckIds.indexOf('dist-sentinels')).toBe(
      releaseCheckIds.indexOf('inventory-gate') + 1,
    )
    expect(releaseCheckIds.indexOf('package-api-gate')).toBe(
      releaseCheckIds.indexOf('dist-sentinels') + 1,
    )
    expect(releaseCheckIds.indexOf('guarantee-evidence')).toBe(
      releaseCheckIds.indexOf('package-api-gate') + 1,
    )
    expect(releaseCheckIds.indexOf('confidence-report')).toBe(
      releaseCheckIds.indexOf('guarantee-evidence') + 1,
    )
    expect(releaseCheckIds).toContain('theme-check')
    expect(releaseCheckIds).toContain('jde-drift')
    expect(releaseCheckIds).toContain('statecharts')
    expect(releaseCheckIds).toContain('effect-gateway')
    expect(releaseCheckIds).toContain('ecosystem-build')
    expect(releaseCheckIds).toContain('ecosystem-api')
    expect(releaseCheckIds).toContain('contracts-check')
    expect(releaseCheckIds).toContain('e2e')
    expect(releaseCheckIds).toContain('inventory-gate')
    expect(releaseCheckIds).toContain('guarantee-evidence')
    expect(releaseCheckIds).toContain('ignition-cas-conformance')
    expect(releaseCheckIds).toContain('mutation-changed')
    expect(releaseCheckIds).toContain('tier0-ast-mutation-changed')
    expect(releaseCheckIds).toContain('ignition-gateway-tests')
    // browser-ltl verifies the Studio receipt and Player dist that the e2e step builds.
    expect(releaseCheckIds).toContain('browser-ltl')
    expect(releaseCheckIds.indexOf('e2e')).toBeLessThan(releaseCheckIds.indexOf('browser-ltl'))
    expect(release.checks.find((step) => step.id === 'browser-ltl')?.args).toEqual([
      join(root, 'scripts', 'browser-ltl.ts'),
      '--verify-digest',
    ])
    expect(release.build.map((s) => s.id)).toEqual([
      'build-studio',
      'smoke-stacks',
      'package-studio',
    ])
  })

  it('builds Studio once in ci-linux/ci-windows and verifies immutable dist digest across smoke, package, and LTL', () => {
    const root = '/repo'
    const ciLinux = getProfileSteps('ci-linux', root)
    const ciIds = ciLinux.map((s) => s.id)
    expect(ciIds.filter((id) => id === 'build-studio')).toHaveLength(1)
    expect(ciIds).toContain('effect-gateway')
    expect(ciIds).toContain('browser-tests')
    expect(ciIds.indexOf('browser-tests')).toBe(ciIds.indexOf('unit-tests') + 1)
    expect(ciIds).toContain('guarantee-evidence')
    expect(ciIds).toContain('contracts-check')
    expect(ciIds).toContain('e2e')
    expect(ciIds.indexOf('inventory-gate')).toBe(ciIds.indexOf('e2e') + 1)
    expect(ciIds.indexOf('dist-sentinels')).toBe(ciIds.indexOf('inventory-gate') + 1)
    expect(ciIds).toContain('package-api-gate')
    expect(ciIds.indexOf('package-api-gate')).toBe(ciIds.indexOf('dist-sentinels') + 1)
    expect(ciIds.indexOf('guarantee-evidence')).toBe(ciIds.indexOf('package-api-gate') + 1)
    expect(ciIds.indexOf('confidence-report')).toBe(ciIds.indexOf('guarantee-evidence') + 1)
    expect(ciIds).toContain('ignition-cas-conformance')
    expect(ciIds).toContain('mutation-changed')
    expect(ciIds).toContain('tier0-ast-mutation-changed')
    expect(ciIds).toContain('ecosystem-verify-tarballs')
    expect(ciIds).toContain('ignition-gateway-tests')
    const ciWindowsIds = getProfileSteps('ci-windows', root).map((s) => s.id)
    expect(ciWindowsIds).toContain('browser-tests')
    expect(ciWindowsIds.indexOf('browser-tests')).toBe(ciWindowsIds.indexOf('unit-tests') + 1)
    expect(ciWindowsIds).toContain('contracts-check')
    expect(ciWindowsIds).toContain('e2e')
    expect(ciWindowsIds.indexOf('inventory-gate')).toBe(ciWindowsIds.indexOf('e2e') + 1)
    expect(ciWindowsIds.indexOf('dist-sentinels')).toBe(ciWindowsIds.indexOf('inventory-gate') + 1)
    expect(ciWindowsIds).toContain('package-api-gate')
    expect(ciWindowsIds.indexOf('package-api-gate')).toBe(
      ciWindowsIds.indexOf('dist-sentinels') + 1,
    )
    expect(ciWindowsIds.indexOf('guarantee-evidence')).toBe(
      ciWindowsIds.indexOf('package-api-gate') + 1,
    )
    expect(ciWindowsIds).toContain('guarantee-evidence')
    expect(ciWindowsIds.indexOf('confidence-report')).toBe(
      ciWindowsIds.indexOf('guarantee-evidence') + 1,
    )
    const distSentinelsStep = buildCheckCatalog(root)['dist-sentinels']
    expect(distSentinelsStep).toEqual({
      id: 'dist-sentinels',
      label: 'Built production dist sentinel scan',
      args: [join(root, 'scripts', 'check-registry.ts'), '--step=dist-sentinels'],
    })
    const packageApiGateStep = buildCheckCatalog(root)['package-api-gate']
    expect(packageApiGateStep).toEqual({
      id: 'package-api-gate',
      label: 'Package API inventory completeness gate (packed tarballs)',
      args: [join(root, 'scripts', 'package-api-gate.ts')],
    })
    const confidenceReportStep = buildCheckCatalog(root)['confidence-report']
    expect(confidenceReportStep).toEqual({
      id: 'confidence-report',
      label: 'Per-lane hermetic confidence report',
      args: [join(root, 'scripts', 'confidence-report.ts'), '--lane=hermetic', '--check'],
    })
    const browserTestsStep = buildCheckCatalog(root)['browser-tests']
    expect(browserTestsStep).toEqual({
      id: 'browser-tests',
      label: 'Browser component tests',
      args: [
        join(root, 'node_modules', 'vite-plus', 'bin', 'vp'),
        'test',
        'run',
        '--project',
        'browser',
      ],
    })
    expect(ciWindowsIds).toContain('ignition-cas-conformance')
    // Windows runs every Linux step except the Ignition ones, which need Gradle or its bundle.
    const linuxOnly = ['ignition-gateway-tests', 'build-ignition-web', 'smoke-ignition']
    expect(ciWindowsIds).toEqual(ciIds.filter((id) => !linuxOnly.includes(id)))
    for (const id of [
      'ecosystem-verify-tarballs',
      'mutation-changed',
      'tier0-ast-mutation-changed',
    ]) {
      expect(ciWindowsIds).toContain(id)
    }
    expect(ciIds.filter((id) => id === 'build-ignition-web')).toHaveLength(1)
    expect(ciIds).toContain('smoke-ignition')
    expect(ciWindowsIds).not.toContain('smoke-ignition')
    expect(ciIds.indexOf('build-studio')).toBeLessThan(ciIds.indexOf('smoke-stacks'))
    expect(ciIds.indexOf('smoke-stacks')).toBeLessThan(ciIds.indexOf('package-studio'))
    expect(ciIds.indexOf('package-studio')).toBeLessThan(ciIds.indexOf('browser-ltl-ci'))
    expect(ciIds.indexOf('build-ignition-web')).toBeLessThan(ciIds.indexOf('smoke-ignition'))
    expect(ciIds.indexOf('smoke-ignition')).toBeLessThan(ciIds.indexOf('browser-ltl-ci'))
    for (const id of ['smoke-stacks', 'package-studio', 'browser-ltl-ci']) {
      const step = ciLinux.find((s) => s.id === id)
      expect(step?.args).toContain('--verify-digest')
    }
    const ignitionBuild = ciLinux.find((s) => s.id === 'build-ignition-web')
    expect(ignitionBuild?.cwd).toBe(join(root, 'packages', 'rondo-ignition-web'))
    expect(ignitionBuild?.args).toEqual([
      join(root, 'node_modules', 'vite-plus', 'bin', 'vp'),
      'build',
    ])
    const ignitionSmoke = ciLinux.find((s) => s.id === 'smoke-ignition')
    expect(ignitionSmoke?.args).toEqual([join(root, 'scripts', 'smoke-ignition.ts')])
    const catalog = buildCheckCatalog(root)
    for (const id of ['browser-ltl', 'browser-ltl-ci']) {
      const step = catalog[id]
      expect(
        step?.args.some((arg) => arg.startsWith('--seed=') || arg.startsWith('--steps=')),
      ).toBe(false)
    }

    // Wire-up guard: package.json and ci.yml actually invoke scripts/check-registry.ts
    const pkgJson = JSON.parse(readFileSync('package.json', 'utf8')) as {
      readonly scripts: Record<string, string>
    }
    expect(pkgJson.scripts['verify']).toContain('scripts/check-registry.ts --profile=verify')
    expect(pkgJson.scripts['test:browser']).toBe('vp test run --project browser')
    expect(pkgJson.scripts['package']).toContain('scripts/check-registry.ts --profile=package')
    expect(pkgJson.scripts['fuzz:browser']).toContain('--explore')
    expect(pkgJson.scripts['fuzz:orchestrator']).toContain('--explore')
    const ciYml = readFileSync('.github/workflows/ci.yml', 'utf8')
    expect(ciYml).toContain('scripts/check-registry.ts --profile=ci-linux')
    expect(ciYml).toContain('scripts/check-registry.ts --profile=ci-windows')
    expect(ciYml).toContain('Upload check timing record')
    expect(ciYml).toContain('path: .verifiability-cache/timings/*.json')
    expect(ciYml).toContain('if: always()')
    const ignYml = readFileSync('.github/workflows/ignition-module.yml', 'utf8')
    expect(ignYml).toContain("'packages/durable-effects/**'")
    expect(ignYml).toContain("'packages/rondo-stacks/**'")
    expect(ignYml).toContain('scripts/check-registry.ts --step=ignition-cas-conformance')
    expect(pkgJson.scripts['ignition:test']).toContain(
      'scripts/check-registry.ts --step=ignition-gateway-tests',
    )
  })
})

describe('studio dist test-sentinel scan', () => {
  const EXPECTED_SENTINELS = [
    'e1:operating-context',
    '__RONDO_QUALIFY',
    '__RONDO_INTENT_PROBE',
    '__RONDO_OUTBOUND_INTENT_PROBE',
    'createMemoryJournalStore',
    'createMemoryStackRuntimeEnv',
    'createMemoryBlobStore',
    'createMemoryCasKv',
    '@tamesystems/durable-effects/testing',
    '@tamesystems/rondo-stacks/testing',
    '@tamesystems/rondo-host/testing',
  ] as const

  it('rejects built production assets containing qualification hooks or seam events', () => {
    const root = makeTempDir()
    mkdirSync(join(root, 'assets'), { recursive: true })
    writeFileSync(join(root, 'assets', 'clean.js'), 'console.log("ok")')
    expect(() => assertDistFreeOfTestSentinels(root)).not.toThrow()
    writeFileSync(join(root, 'assets', 'leaked.js'), 'window.__RONDO_QUALIFY_ERRORS__ = 1')
    expect(() => assertDistFreeOfTestSentinels(root)).toThrow(/__RONDO_QUALIFY/)
    writeFileSync(join(root, 'assets', 'leaked.js'), 'window.dispatchEvent("e1:operating-context")')
    expect(() => assertDistFreeOfTestSentinels(root)).toThrow(/e1:operating-context/)
  })

  it('exports FORBIDDEN_PRODUCTION_DIST_SENTINELS and rejects every forbidden test, memory-factory, and qualification sentinel naming both file and sentinel', () => {
    expect(FORBIDDEN_PRODUCTION_DIST_SENTINELS).toEqual(
      expect.arrayContaining([...EXPECTED_SENTINELS]),
    )
    for (const sentinel of EXPECTED_SENTINELS) {
      const dist = makeTempDir()
      mkdirSync(join(dist, 'assets'), { recursive: true })
      writeFileSync(join(dist, 'assets', 'bundle.js'), `const leaked = "${sentinel}";`)
      expect(() => assertDistFreeOfTestSentinels(dist)).toThrow(
        new RegExp(`${sentinel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*assets/bundle\\.js`),
      )
    }
  })

  it('scans all built production dist bundles, fails on missing required Classic Pages, and rejects leaks in Studio, Player, and Ignition UMD dists', () => {
    const root = makeTempDir()
    const studioDist = join(root, 'apps', 'studio', 'dist')
    const playerDist = join(root, 'apps', 'player', 'dist')
    const ignitionDist = join(root, 'packages', 'rondo-ignition-web', 'dist')
    const webDist = join(root, 'apps', 'web', 'dist')

    // Missing required Classic Pages dists fail closed by default
    expect(() => assertProductionDistsFreeOfTestSentinels(root)).toThrow(/apps\/studio\/dist/)

    mkdirSync(join(studioDist, 'assets'), { recursive: true })
    writeFileSync(join(studioDist, 'home.html'), '<!doctype html>')
    writeFileSync(join(studioDist, 'assets', 'studio.js'), 'console.log("studio")')
    expect(() => assertProductionDistsFreeOfTestSentinels(root)).toThrow(/apps\/player\/dist/)

    // Empty required dist also fails closed
    mkdirSync(playerDist, { recursive: true })
    expect(() => assertProductionDistsFreeOfTestSentinels(root)).toThrow(/apps\/player\/dist/)

    mkdirSync(join(playerDist, 'assets'), { recursive: true })
    writeFileSync(join(playerDist, 'home.html'), '<!doctype html>')
    writeFileSync(join(playerDist, 'assets', 'player.js'), 'console.log("player")')
    expect(assertProductionDistsFreeOfTestSentinels(root)).toEqual([
      'apps/studio/dist',
      'apps/player/dist',
    ])

    // Clean optional Ignition UMD and web dists pass
    mkdirSync(ignitionDist, { recursive: true })
    writeFileSync(join(ignitionDist, 'e1-stacks-perspective.umd.js'), 'console.log("ignition")')
    mkdirSync(webDist, { recursive: true })
    writeFileSync(join(webDist, 'index.html'), '<!doctype html>')
    expect(assertProductionDistsFreeOfTestSentinels(root)).toEqual([
      'apps/studio/dist',
      'apps/player/dist',
      'packages/rondo-ignition-web/dist',
      'apps/web/dist',
    ])

    // Negative controls: every sentinel leaked into Studio, Player, or Ignition UMD fails
    for (const sentinel of EXPECTED_SENTINELS) {
      const escaped = sentinel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      writeFileSync(join(studioDist, 'assets', 'studio.js'), `const x = "${sentinel}";`)
      expect(() => assertProductionDistsFreeOfTestSentinels(root)).toThrow(
        new RegExp(`${escaped}.*assets/studio\\.js`),
      )
      writeFileSync(join(studioDist, 'assets', 'studio.js'), 'console.log("studio")')

      writeFileSync(join(playerDist, 'assets', 'player.js'), `const x = "${sentinel}";`)
      expect(() => assertProductionDistsFreeOfTestSentinels(root)).toThrow(
        new RegExp(`${escaped}.*assets/player\\.js`),
      )
      writeFileSync(join(playerDist, 'assets', 'player.js'), 'console.log("player")')

      writeFileSync(join(ignitionDist, 'e1-stacks-perspective.umd.js'), `const x = "${sentinel}";`)
      expect(() => assertProductionDistsFreeOfTestSentinels(root)).toThrow(
        new RegExp(`${escaped}.*e1-stacks-perspective\\.umd\\.js`),
      )
      writeFileSync(join(ignitionDist, 'e1-stacks-perspective.umd.js'), 'console.log("ignition")')
    }

    // requireClassicPages: false still scans present optional dists
    const optionalOnlyRoot = makeTempDir()
    const optIgnition = join(optionalOnlyRoot, 'packages', 'rondo-ignition-web', 'dist')
    mkdirSync(optIgnition, { recursive: true })
    writeFileSync(join(optIgnition, 'e1-stacks-perspective.umd.js'), 'console.log("clean")')
    expect(
      assertProductionDistsFreeOfTestSentinels(optionalOnlyRoot, { requireClassicPages: false }),
    ).toEqual(['packages/rondo-ignition-web/dist'])
    writeFileSync(
      join(optIgnition, 'e1-stacks-perspective.umd.js'),
      'const kv = createMemoryCasKv()',
    )
    expect(() =>
      assertProductionDistsFreeOfTestSentinels(optionalOnlyRoot, { requireClassicPages: false }),
    ).toThrow(/createMemoryCasKv.*e1-stacks-perspective\.umd\.js/)
  })

  it('rejects a fresh dist digest receipt in verifyDistDigest when a forbidden sentinel is present', () => {
    const root = makeTempDir()
    const dist = join(root, 'apps', 'player', 'dist')
    mkdirSync(join(dist, 'assets'), { recursive: true })
    writeFileSync(join(dist, 'home.html'), '<!doctype html>')
    writeFileSync(join(dist, 'assets', 'app.js'), 'const env = createMemoryStackRuntimeEnv()')
    writeDistDigest(root, dist, 'player')
    expect(() => verifyDistDigest({ rootDir: root, distDir: dist, page: 'player' })).toThrow(
      /createMemoryStackRuntimeEnv.*assets\/app\.js/,
    )
  })
})

describe('immutable dist/ digest provenance', () => {
  it('writes, reads, and verifies byte-for-byte dist digests and rejects any post-build tampering', () => {
    const root = makeTempDir()
    const dist = join(root, 'apps', 'studio', 'dist')
    mkdirSync(join(dist, 'assets'), { recursive: true })
    writeFileSync(join(dist, 'home.html'), '<!doctype html><script src="assets/app.js"></script>')
    writeFileSync(join(dist, 'assets', 'app.js'), 'console.log("ok")')

    // Missing manifest fails closed
    expect(() => verifyDistDigest({ rootDir: root, distDir: dist, page: 'studio' })).toThrow(
      /Missing immutable dist\/ digest manifest/,
    )

    const written = writeDistDigest(root, dist, 'studio')
    expect(written.fileCount).toBe(2)
    expect(readDistDigest(root, 'studio')?.digest).toBe(written.digest)
    expect(verifyDistDigest({ rootDir: root, distDir: dist, page: 'studio' }).digest).toBe(
      written.digest,
    )

    // Mutating a single byte inside dist/ must fail verification immediately
    writeFileSync(join(dist, 'assets', 'app.js'), 'console.log("tampered")')
    expect(computeDistDigest(dist, 'studio', root).digest).not.toBe(written.digest)
    expect(() => verifyDistDigest({ rootDir: root, distDir: dist, page: 'studio' })).toThrow(
      /Immutable dist\/ digest mismatch/,
    )
  })

  it('refuses to certify a missing or empty dist/ directory', () => {
    const root = makeTempDir()
    const emptyDist = join(root, 'apps', 'studio', 'dist')
    expect(() => computeDistDigest(emptyDist, 'studio', root)).toThrow(/does not exist/)
    mkdirSync(emptyDist, { recursive: true })
    expect(() => computeDistDigest(emptyDist, 'studio', root)).toThrow(/is empty/)
  })

  it('prevents NUL-byte framing collisions (x + "b\\0y" vs x:"b" + y:"")', () => {
    const rootA = makeTempDir()
    const distA = join(rootA, 'apps', 'studio', 'dist')
    mkdirSync(distA, { recursive: true })
    writeFileSync(join(distA, 'x'), Buffer.from('b\0y', 'utf8'))

    const rootB = makeTempDir()
    const distB = join(rootB, 'apps', 'studio', 'dist')
    mkdirSync(distB, { recursive: true })
    writeFileSync(join(distB, 'x'), Buffer.from('b', 'utf8'))
    writeFileSync(join(distB, 'y'), Buffer.from('', 'utf8'))

    const manifestA = computeDistDigest(distA, 'studio', rootA)
    const manifestB = computeDistDigest(distB, 'studio', rootB)
    expect(manifestA.version).toBe(2)
    expect(manifestB.version).toBe(2)
    expect(manifestA.digest).not.toBe(manifestB.digest)
  })

  it('binds gitHead and source freshness at consume time and supports invocation-scoped receipts', () => {
    const root = makeTempDir()
    const runGit = (args: readonly string[]) =>
      execFileSync('git', [...args], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        },
      })

    runGit(['init', '-b', 'main'])
    mkdirSync(join(root, 'apps', 'studio', 'app'), { recursive: true })
    mkdirSync(join(root, 'apps', 'studio', 'dist'), { recursive: true })
    writeFileSync(join(root, '.gitignore'), 'apps/studio/dist/\n.verifiability-cache/\n')
    writeFileSync(join(root, 'apps', 'studio', 'app', 'main.ts'), 'export const v = 1\n')
    runGit(['add', '.'])
    runGit(['commit', '-m', 'init'])

    const dist = join(root, 'apps', 'studio', 'dist')
    writeFileSync(join(dist, 'home.html'), '<!doctype html>')

    const receiptPath = createInvocationReceiptPath(root, 'studio')
    expect(resolveBuildReceiptPath(root, 'studio', [`--receipt=${receiptPath}`], {})).toBe(
      receiptPath,
    )
    expect(
      resolveBuildReceiptPath(root, 'studio', [], { [BUILD_RECEIPT_ENV_VAR]: receiptPath }),
    ).toBe(receiptPath)

    // Missing invocation receipt fails even if default receipt exists or expectedDigest is supplied
    writeDistDigest(root, dist, 'studio')
    expect(() =>
      verifyDistDigest({ rootDir: root, distDir: dist, page: 'studio', receiptPath }),
    ).toThrow(/Missing immutable dist\/ digest manifest/)
    expect(() =>
      verifyDistDigest({
        rootDir: root,
        distDir: dist,
        page: 'studio',
        receiptPath,
        expectedDigest: computeDistDigest(dist, 'studio', root).digest,
      }),
    ).toThrow(/Missing immutable dist\/ digest manifest/)

    const written = writeDistDigest(root, dist, 'studio', receiptPath)
    expect(written.gitHead).toMatch(/^[0-9a-f]{40}$/)
    expect(
      verifyDistDigest({ rootDir: root, distDir: dist, page: 'studio', receiptPath }).digest,
    ).toBe(written.digest)
    expect(
      verifyDistDigest({
        rootDir: root,
        distDir: dist,
        page: 'studio',
        receiptPath,
        expectedDigest: written.digest,
      }).digest,
    ).toBe(written.digest)

    // Editing a source file after build invalidates source freshness immediately,
    // even when an explicit expectedDigest is supplied
    writeFileSync(join(root, 'apps', 'studio', 'app', 'main.ts'), 'export const v = 2\n')
    expect(() =>
      verifyDistDigest({ rootDir: root, distDir: dist, page: 'studio', receiptPath }),
    ).toThrow(/source files changed since build/)
    expect(() =>
      verifyDistDigest({
        rootDir: root,
        distDir: dist,
        page: 'studio',
        receiptPath,
        expectedDigest: written.digest,
      }),
    ).toThrow(/source files changed since build/)

    // Committing advances gitHead and fails HEAD provenance check, even with expectedDigest
    runGit(['add', 'apps/studio/app/main.ts'])
    runGit(['commit', '-m', 'bump'])
    expect(() =>
      verifyDistDigest({ rootDir: root, distDir: dist, page: 'studio', receiptPath }),
    ).toThrow(/built at git HEAD/)
    expect(() =>
      verifyDistDigest({
        rootDir: root,
        distDir: dist,
        page: 'studio',
        receiptPath,
        expectedDigest: written.digest,
      }),
    ).toThrow(/built at git HEAD/)
  })
})

const OVERLAPPED_IDS: readonly string[] = [
  'theme-check',
  'jde-drift',
  'statecharts',
  'effect-gateway',
]

function readOnlyTimingRecord(root: string): TimingRecord {
  const timingsDir = join(root, '.verifiability-cache', 'timings')
  const files = readdirSync(timingsDir)
  expect(files).toHaveLength(1)
  return JSON.parse(readFileSync(join(timingsDir, files[0] ?? ''), 'utf8')) as TimingRecord
}

describe('overlapped read-only steps (R11.15)', () => {
  it('starts all four before any ends, keeps every other step alone, and records the same steps in order', async () => {
    const root = makeTempDir()
    const running = new Set<string>()
    const alongside = new Map<string, readonly string[]>()
    const record = await executeProfile('verify', root, {
      env: {},
      runStep: async (step) => {
        running.add(step.id)
        await new Promise((resolveTick) => {
          setImmediate(resolveTick)
        })
        alongside.set(step.id, [...running].sort())
        await new Promise((resolveTick) => {
          setImmediate(resolveTick)
        })
        running.delete(step.id)
      },
    })
    const ids = getProfileSteps('verify', root, {}).map((step) => step.id)
    expect(record.steps.map((step) => step.id)).toEqual(ids)
    expect(record.steps.every((step) => step.status === 'passed')).toBe(true)
    expect([...alongside.keys()].sort()).toEqual([...ids].sort())
    for (const id of ids) {
      expect(alongside.get(id)).toEqual(
        OVERLAPPED_IDS.includes(id) ? [...OVERLAPPED_IDS].sort() : [id],
      )
    }
  })

  it('lets the whole group finish, then fails with the first failure in step order', async () => {
    const root = makeTempDir()
    const finished: string[] = []
    await expect(
      executeProfile('verify', root, {
        env: {},
        runStep: async (step) => {
          if (step.id === 'effect-gateway') {
            throw new StepExecutionError('gateway failed first in time', 3)
          }
          await new Promise((resolveTick) => {
            setImmediate(resolveTick)
          })
          if (step.id === 'jde-drift') {
            throw new StepExecutionError('drift failed first in step order', 4)
          }
          finished.push(step.id)
        },
      }),
    ).rejects.toThrow('drift failed first in step order')
    expect(finished).toEqual(['vp-check', 'theme-check', 'statecharts'])
    const record = readOnlyTimingRecord(root)
    expect(record.steps.slice(0, 5).map((step) => [step.id, step.status, step.exitStatus])).toEqual(
      [
        ['vp-check', 'passed', 0],
        ['theme-check', 'passed', 0],
        ['jde-drift', 'failed', 4],
        ['statecharts', 'passed', 0],
        ['effect-gateway', 'failed', 3],
      ],
    )
    expect(record.steps.slice(5).every((step) => step.status === 'not-reached')).toBe(true)
  })

  it('runs real child processes together, prints their output in step order, and stops on a non-zero exit', async () => {
    const root = makeTempDir()
    const script = (relPath: string, body: string) => {
      const path = join(root, relPath)
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, body)
    }
    // Each child waits until all four have started, so running them one by one would time out.
    const child = (name: string, delayMs: number, exitCode: number) => `
      const fs = require('node:fs')
      fs.writeFileSync('started-${name}', '')
      const deadline = Date.now() + 20000
      const poll = () => {
        if (fs.readdirSync('.').filter((file) => file.startsWith('started-')).length < 4) {
          if (Date.now() > deadline) {
            process.exit(99)
          }
          setTimeout(poll, 10)
          return
        }
        setTimeout(() => {
          console.log('out ${name}')
          console.error('err ${name}')
          process.exitCode = ${exitCode}
        }, ${delayMs})
      }
      poll()
    `
    writeFileSync(join(root, 'package.json'), '{"type":"commonjs"}')
    script('node_modules/vite-plus/bin/vp', 'process.exitCode = 0\n')
    script('scripts/check-registry.ts', child('theme', 300, 0))
    script('scripts/check-jde-drift.ts', child('drift', 150, 0))
    script('scripts/check-statecharts.ts', child('statecharts', 0, 5))
    script('scripts/effect-gateway.ts', child('gateway', 0, 0))

    const written: string[] = []
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      written.push(String(chunk))
      return true
    })
    try {
      await expect(executeProfile('verify', root, { env: {} })).rejects.toMatchObject({
        name: 'StepExecutionError',
        exitStatus: 5,
      })
    } finally {
      stdout.mockRestore()
    }
    const output = written.join('')
    const order = [
      '==> [vp-check]',
      '==> [theme-check]',
      'out theme',
      '==> [jde-drift]',
      'out drift',
      '==> [statecharts]',
      'out statecharts',
      '==> [effect-gateway]',
      'out gateway',
    ].map((text) => output.indexOf(text))
    expect(order).not.toContain(-1)
    expect(order).toEqual(order.toSorted((a, b) => a - b))
    expect(output).toContain('err statecharts')
    expect(output).not.toContain('==> [ecosystem-build]')
    const record = readOnlyTimingRecord(root)
    expect(record.steps.slice(0, 6).map((step) => step.status)).toEqual([
      'passed',
      'passed',
      'passed',
      'failed',
      'passed',
      'not-reached',
    ])
  })
})

interface WorkflowStep {
  readonly name?: string
  readonly uses?: string
  readonly run?: string
  readonly if?: string
  readonly env?: Record<string, string>
  readonly with?: Record<string, unknown>
}

interface Workflow {
  readonly on: Record<string, unknown>
  readonly permissions: Record<string, string>
  readonly jobs: Record<string, { readonly steps: readonly WorkflowStep[] }>
}

function readWorkflow(name: string): Workflow {
  return parse(readFileSync(join('.github', 'workflows', name), 'utf8')) as Workflow
}

function workflowSteps(workflow: Workflow): readonly WorkflowStep[] {
  return Object.values(workflow.jobs).flatMap((job) => job.steps)
}

describe('CI lanes and scheduled workflows', () => {
  const ciSteps = () => readWorkflow('ci.yml').jobs['verify']?.steps ?? []

  it('sets up Java 17 and Gradle on Linux before the registry runs, and gives both lanes the push range', () => {
    const steps = ciSteps()
    const java = steps.find((step) => step.uses?.startsWith('actions/setup-java@'))
    expect(java?.if).toBe("runner.os == 'Linux'")
    expect(java?.with).toEqual({ distribution: 'temurin', 'java-version': 17 })
    const gradle = steps.find((step) => step.uses?.startsWith('gradle/actions/setup-gradle@'))
    expect(gradle?.if).toBe("runner.os == 'Linux'")
    expect(gradle?.with).toEqual({ 'gradle-version': '9.9.3' })
    for (const lane of ['ci-linux', 'ci-windows']) {
      const run = steps.find((step) => step.run?.includes(`--profile=${lane}`))
      expect(run?.env).toEqual({ GITHUB_EVENT_BEFORE: '${{ github.event.before }}' })
      expect(steps.indexOf(run!)).toBeGreaterThan(steps.indexOf(gradle!))
    }
  })

  it('runs full qualification and a Kotlin compile every night, with read-only permissions', () => {
    const workflow = readWorkflow('qualify-nightly.yml')
    expect(workflow.on).toHaveProperty('schedule')
    expect(workflow.permissions).toEqual({ contents: 'read' })
    const scripts = workflowSteps(workflow).flatMap((step) => step.run ?? [])
    const qualify = scripts.find((run) => run.includes('--full'))
    const script = /node (scripts\/\S+\.ts) --full/.exec(qualify ?? '')?.[1] ?? ''
    expect(existsSync(script)).toBe(true)
    expect(scripts.some((run) => /gradlew .*:app:compile\w+Kotlin/.test(run))).toBe(true)
  })

  it('attaches a CycloneDX SBOM to the ecosystem and native release artifacts', () => {
    for (const [name, directory] of [
      ['ecosystem-release.yml', 'release/packages/'],
      ['native-release.yml', 'release-artifacts/'],
    ] as const) {
      const job = Object.values(readWorkflow(name).jobs).find((each) =>
        each.steps.some((step) =>
          step.run?.includes(`scripts/generate-sbom.ts --out=${directory}sbom.cdx.json`),
        ),
      )
      const steps = job?.steps ?? []
      const sbom = steps.findIndex((step) => step.run?.includes('generate-sbom.ts'))
      const upload = steps.findIndex(
        (step) =>
          step.uses?.startsWith('actions/upload-artifact@') === true &&
          step.with?.['path'] === directory,
      )
      expect(sbom).toBeGreaterThan(-1)
      expect(upload).toBeGreaterThan(sbom)
    }
  })

  it('asks every pull request for the defect class and its mechanical guard (R10.6)', () => {
    const template = readFileSync('.github/PULL_REQUEST_TEMPLATE.md', 'utf8')
    expect(template).toMatch(/- \[ \] .*defect class/i)
    expect(template).toMatch(/- \[ \] .*guard/i)
  })
})

describe('slow-gate alert workflow (R11.5)', () => {
  const workflow = () => readWorkflow('gate-timings-alert.yml')

  it('runs on a schedule only, so it can never fail a pull request, and reads the timings CI saves', () => {
    expect(Object.keys(workflow().on).sort()).toEqual(['schedule', 'workflow_dispatch'])
    expect(workflow().permissions).toEqual({ contents: 'read', issues: 'write' })
    const saved = workflowSteps(readWorkflow('ci.yml')).find(
      (step) => step.with?.['path'] === '.verifiability-cache/timings-history',
    )
    const restores = workflowSteps(workflow()).filter((step) =>
      step.uses?.startsWith('actions/cache/restore@'),
    )
    expect(restores.map((step) => step.with?.['restore-keys'])).toEqual([
      'gate-timings-Linux-',
      'gate-timings-Windows-',
    ])
    expect(saved?.with?.['key']).toMatch(/^gate-timings-\$\{\{ runner\.os \}\}-/)
    for (const restore of restores) {
      expect(restore.with?.['path']).toBe(saved?.with?.['path'])
      expect(restore.with?.['enableCrossOsArchive']).toBe(saved?.with?.['enableCrossOsArchive'])
    }
  })

  /** Runs the workflow's own shell steps against `count` timing records and a recording `gh`. */
  function runAlert(count: number, durationMs: number, openIssues: readonly unknown[]) {
    const dir = makeTempDir()
    const history = join(dir, 'history')
    const bin = join(dir, 'bin')
    mkdirSync(history)
    mkdirSync(bin)
    for (let index = 0; index < count; index += 1) {
      const startedAtMs = 1_700_000_000_000 + index * 60_000
      writeFileSync(
        join(history, `ci-linux-${String(index).padStart(3, '0')}.json`),
        JSON.stringify({
          version: 1,
          profile: 'ci-linux',
          gitSha: 'sha',
          startedAtMs,
          endedAtMs: startedAtMs + durationMs,
          durationMs,
          runner: { os: 'linux', arch: 'x64', cpuCount: 4, ci: true, nodeVersion: 'v24' },
          steps: [],
        }),
      )
    }
    const log = join(dir, 'gh.log')
    writeFileSync(
      join(bin, 'gh'),
      `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(process.env.GH_LOG, JSON.stringify(args) + '\\n')
if (args[1] === 'list') {
  process.stdout.write(process.env.GH_OPEN_ISSUES)
}
const file = args.indexOf('--body-file')
if (file !== -1) {
  fs.writeFileSync(process.env.GH_LOG + '.body', fs.readFileSync(args[file + 1], 'utf8'))
}
`,
      { mode: 0o755 },
    )
    const fakeGh = join(bin, 'gh')
    const steps = workflowSteps(workflow()).filter((step) => step.run !== undefined)
    let stdout = ''
    for (const step of steps) {
      // On Windows, execFileSync('gh', ...) ignores POSIX shebang scripts and invokes system gh.exe.
      // Pass fakeGh via env so Windows backslashes never cross bash -c / CreateProcess quoting.
      const script = (step.run ?? '')
        .replaceAll('.verifiability-cache/timings-history', '$HISTORY')
        .replaceAll(
          "execFileSync('gh', args",
          process.platform === 'win32'
            ? 'execFileSync(process.execPath, [process.env.FAKE_GH, ...args]'
            : "execFileSync('gh', args",
        )
      const run = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}${delimiter}${process.env['PATH'] ?? ''}`,
          FAKE_GH: fakeGh,
          HISTORY: history,
          RUNNER_TEMP: dir,
          GITHUB_REPOSITORY: 'example/repo',
          GH_LOG: log,
          GH_OPEN_ISSUES: JSON.stringify(openIssues),
        },
      })
      expect(run.status, run.stderr).toBe(0)
      stdout += run.stdout
    }
    const calls = existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => (JSON.parse(line) as string[]).slice(0, 3))
      : []
    const body = existsSync(`${log}.body`) ? readFileSync(`${log}.body`, 'utf8') : ''
    return { calls, body, stdout }
  }

  const SLOW_MS = 200_000
  const TITLE = 'Slow gate alert: verification gates over budget'

  it('stays silent within budget and after one slow window, and warns when there are no records', () => {
    expect(runAlert(60, 1_000, []).calls).toEqual([])
    expect(runAlert(30, SLOW_MS, []).calls).toEqual([])
    const empty = runAlert(0, 0, [])
    expect(empty.calls).toEqual([])
    expect(empty.stdout).toContain('::warning')
  })

  it('opens one issue after two slow windows, then updates that issue instead of opening another', () => {
    const first = runAlert(60, SLOW_MS, [{ number: 4, title: `${TITLE} (unrelated)` }])
    expect(first.calls.map((call) => call[1])).toEqual(['list', 'create'])
    expect(first.body).toContain('linux-x64:profile:ci-linux')
    expect(first.body).toContain('window 2')

    const second = runAlert(60, SLOW_MS, [{ number: 12, title: TITLE }])
    expect(second.calls.map((call) => call.slice(1))).toEqual([
      ['list', expect.any(String)],
      ['edit', '12'],
    ])
    expect(second.body).toContain('linux-x64:profile:ci-linux')
  })
})

describe('profile timing records', () => {
  it('writes a machine-readable timing record for every profile run', async () => {
    const root = makeTempDir()
    const cacheDir = join(root, '.verifiability-cache')
    mkdirSync(cacheDir, { recursive: true })
    writeFileSync(join(cacheDir, 'ast-mutants-v5.json'), '{}')
    writeFileSync(join(cacheDir, 'dist-digest-studio.json'), '{}')

    let clock = 1_700_000_000_000
    const now = () => {
      clock += 10
      return clock
    }
    const env = { CI: 'true', RONDO_TEST_SEED: '7' }
    const record = await executeProfile('verify', root, { env, now, runStep: () => {} })
    const expectedSteps = getProfileSteps('verify', root, env)

    expect(record.version).toBe(1)
    expect(record.profile).toBe('verify')
    expect(record.gitSha).toEqual(expect.any(String))
    expect(record.gitSha.length).toBeGreaterThan(0)
    expect(record.startedAtMs).toBe(clock - (expectedSteps.length * 2 + 1) * 10)
    expect(record.endedAtMs).toBe(clock)
    expect(record.durationMs).toBeGreaterThanOrEqual(0)
    expect(record.runner).toEqual({
      os: process.platform,
      arch: process.arch,
      cpuCount: expect.any(Number),
      ci: true,
      nodeVersion: process.version,
    })
    expect(record.runner.cpuCount).toBeGreaterThan(0)
    expect(record.workers.unitTests).toEqual({
      count: expect.any(Number),
      source: 'default',
    })
    expect(record.workers.unitTests?.count).toBeGreaterThan(0)
    expect(record.cache).toMatchObject({
      buildReceipt: { path: null, existedBeforeRun: false, presentAfterRun: false, reused: false },
      defaultStudioReceiptPresent: true,
      astMutationCachePresent: true,
    })
    expect(record.steps.map((step) => step.id)).toEqual(expectedSteps.map((step) => step.id))
    expect(record.steps.map((step) => step.label)).toEqual(expectedSteps.map((step) => step.label))
    for (const step of record.steps) {
      expect(step.status).toBe('passed')
      expect(step.exitStatus).toBe(0)
      expect(step.startedAtMs).toEqual(expect.any(Number))
      expect(step.endedAtMs).toEqual(expect.any(Number))
      // The four overlapped steps all start before the first one ends, four clock ticks later.
      expect(step.durationMs).toBe(OVERLAPPED_IDS.includes(step.id) ? 40 : 10)
      expect(step.durationMs).toBeGreaterThanOrEqual(0)
      expect((step.endedAtMs ?? Number.NaN) - (step.startedAtMs ?? Number.NaN)).toBe(
        step.durationMs,
      )
    }

    const path = timingsRecordPath(root, 'verify', record.startedAtMs)
    expect(existsSync(path)).toBe(true)
    expect(JSON.parse(readFileSync(path, 'utf8')) as TimingRecord).toEqual(record)
  })

  it('records a failed step with its exit status and marks later steps not reached', async () => {
    const root = makeTempDir()
    let clock = 1_700_000_000_000
    const now = () => {
      clock += 10
      return clock
    }
    const env = {}
    let calls = 0
    await expect(
      executeProfile('verify', root, {
        env,
        now,
        runStep: (step) => {
          calls += 1
          if (step.id === 'ecosystem-build') {
            throw new StepExecutionError('ecosystem build failed', 7)
          }
        },
      }),
    ).rejects.toThrow(/ecosystem build failed/)
    expect(calls).toBe(6)

    const timingsDir = join(root, '.verifiability-cache', 'timings')
    const files = readdirSync(timingsDir)
    expect(files).toHaveLength(1)
    const record = JSON.parse(
      readFileSync(join(timingsDir, files[0] ?? ''), 'utf8'),
    ) as TimingRecord
    expect(record.profile).toBe('verify')
    expect(record.steps[0]).toMatchObject({ id: 'vp-check', status: 'passed', exitStatus: 0 })
    expect(record.steps[5]).toMatchObject({
      id: 'ecosystem-build',
      status: 'failed',
      exitStatus: 7,
    })
    expect(record.steps[5]?.durationMs).toBeGreaterThanOrEqual(0)
    for (const step of record.steps.slice(6)) {
      expect(step).toMatchObject({
        status: 'not-reached',
        startedAtMs: null,
        endedAtMs: null,
        durationMs: null,
        exitStatus: null,
      })
    }
  })

  it('keeps durations non-negative and resolves unit-test worker counts', async () => {
    const root = makeTempDir()
    const ticks = [
      1000, 950, 900, 1300, 1300, 1300, 1300, 1300, 1300, 1300, 1300, 1300, 1300, 1300, 1300, 1300,
      1300, 1300, 1300, 1300, 1300, 1300, 1300, 1300, 1300,
    ]
    const now = () => ticks.shift() ?? 1300
    const record = await executeProfile('verify', root, { env: {}, now, runStep: () => {} })
    expect(record.steps[0]?.durationMs).toBe(0)
    for (const step of record.steps) {
      expect(step.durationMs).toBeGreaterThanOrEqual(0)
    }
    const unitTests = buildCheckCatalog(root, {})['unit-tests']
    expect(resolveUnitTestWorkers(undefined, {}, 8)).toBeNull()
    expect(resolveUnitTestWorkers(unitTests, {}, 8)).toEqual({ count: 7, source: 'default' })
    expect(
      resolveUnitTestWorkers(
        { id: 'unit-tests', label: 'Tests', args: ['vp', 'test', 'run', '--maxWorkers=3'] },
        {},
        8,
      ),
    ).toEqual({ count: 3, source: 'args' })
    expect(resolveUnitTestWorkers(unitTests, { VITEST_MAX_WORKERS: '2' }, 8)).toEqual({
      count: 2,
      source: 'env',
    })
  })
})

describe('unit-test file-order shuffle', () => {
  it('stays deterministic locally and shuffles with a printed, reproducible seed in CI', () => {
    const root = '/repo'
    const local = resolveUnitTestOrder({})
    expect(local).toEqual({ args: [], seed: undefined })
    expect(buildCheckCatalog(root, {})['unit-tests']?.args.slice(3)).toEqual([])

    const ciA = resolveUnitTestOrder({ CI: 'true' }, () => 123456)
    expect(ciA).toEqual({
      args: ['--sequence.shuffle.files', '--sequence.seed=123456'],
      seed: 123456,
    })
    const ciStep = buildCheckCatalog(root, { CI: 'true' })['unit-tests']
    const ciSeed = ciStep?.args.find((arg) => arg.startsWith('--sequence.seed='))?.slice(16)
    expect(ciStep?.args).toContain('--sequence.shuffle.files')
    expect(ciStep?.note).toContain(`Test file order seed: ${ciSeed}`)
    expect(ciStep?.note).toContain(`--sequence.shuffle.files --sequence.seed=${ciSeed}`)

    const explicit = resolveUnitTestOrder({ [TEST_SEED_ENV_VAR]: '3' }, () => 99)
    expect(explicit).toEqual({
      args: ['--sequence.shuffle.files', '--sequence.seed=3'],
      seed: 3,
    })
    expect(() => resolveUnitTestOrder({ [TEST_SEED_ENV_VAR]: '0' })).toThrow(
      /RONDO_TEST_SEED must be an integer/,
    )
    expect(() => resolveUnitTestOrder({ [TEST_SEED_ENV_VAR]: 'nope' })).toThrow(
      /RONDO_TEST_SEED must be an integer/,
    )
  })
})
