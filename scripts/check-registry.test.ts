import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  computeDistDigest,
  getProfileSteps,
  getReleaseSteps,
  readDistDigest,
  verifyDistDigest,
  writeDistDigest,
} from './check-registry.ts'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'e1-pages-registry-test-'))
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

describe('unified executable check registry', () => {
  it('ensures release checks include every verify step plus both handcrafted and Tier-0 AST mutation ratchets', () => {
    const root = '/repo'
    const verifyIds = getProfileSteps('verify', root).map((s) => s.id)
    const release = getReleaseSteps(root)
    const releaseCheckIds = release.checks.map((s) => s.id)
    for (const id of verifyIds) {
      expect(releaseCheckIds).toContain(id)
    }
    expect(releaseCheckIds).toContain('theme-check')
    expect(releaseCheckIds).toContain('jde-drift')
    expect(releaseCheckIds).toContain('statecharts')
    expect(releaseCheckIds).toContain('ecosystem-build')
    expect(releaseCheckIds).toContain('ecosystem-api')
    expect(releaseCheckIds).toContain('ignition-cas-conformance')
    expect(releaseCheckIds).toContain('mutation-changed')
    expect(releaseCheckIds).toContain('tier0-ast-mutation-changed')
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
    expect(ciIds).toContain('ignition-cas-conformance')
    expect(ciIds).toContain('mutation-changed')
    expect(ciIds).toContain('tier0-ast-mutation-changed')
    expect(ciIds).toContain('ecosystem-verify-tarballs')
    expect(getProfileSteps('ci-windows', root).map((s) => s.id)).toContain(
      'ignition-cas-conformance',
    )
    expect(ciIds.indexOf('build-studio')).toBeLessThan(ciIds.indexOf('smoke-stacks'))
    expect(ciIds.indexOf('smoke-stacks')).toBeLessThan(ciIds.indexOf('package-studio'))
    expect(ciIds.indexOf('package-studio')).toBeLessThan(ciIds.indexOf('browser-ltl-ci'))
    for (const id of ['smoke-stacks', 'package-studio', 'browser-ltl-ci']) {
      const step = ciLinux.find((s) => s.id === id)
      expect(step?.args).toContain('--verify-digest')
    }

    // Wire-up guard: package.json and ci.yml actually invoke scripts/check-registry.ts
    const pkgJson = JSON.parse(readFileSync('package.json', 'utf8')) as {
      readonly scripts: Record<string, string>
    }
    expect(pkgJson.scripts['verify']).toContain('scripts/check-registry.ts --profile=verify')
    expect(pkgJson.scripts['package']).toContain('scripts/check-registry.ts --profile=package')
    const ciYml = readFileSync('.github/workflows/ci.yml', 'utf8')
    expect(ciYml).toContain('scripts/check-registry.ts --profile=ci-linux')
    expect(ciYml).toContain('scripts/check-registry.ts --profile=ci-windows')
    const ignYml = readFileSync('.github/workflows/ignition-module.yml', 'utf8')
    expect(ignYml).toContain("'packages/durable-effects/**'")
    expect(ignYml).toContain("'packages/rondo-stacks/**'")
    expect(ignYml).toContain('scripts/check-registry.ts --step=ignition-cas-conformance')
    expect(pkgJson.scripts['ignition:test']).toContain(
      'scripts/check-registry.ts --step=ignition-gateway-tests',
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
})
