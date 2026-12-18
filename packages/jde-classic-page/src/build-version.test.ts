import { linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  describeBuild,
  packageName,
  savePackage,
  UNKNOWN_VERSION,
  versionIn,
  type Git,
} from './build-version.ts'

interface Repository {
  tagsAtHead?: string[]
  describe?: string
  tagsBehind?: string[]
  changes?: string
}

function repository({ tagsAtHead = [], describe, tagsBehind, changes = '' }: Repository): Git {
  const found = describe?.replace(/-\d+-g[0-9a-f]+$/, '')
  const behind = tagsBehind ?? (found === undefined ? [] : [found])
  return (args) => {
    switch (args[0]) {
      case 'rev-parse':
        return '800c695'
      case 'status':
        return changes
      case 'tag': {
        const tags = args.includes('HEAD') ? tagsAtHead : behind
        return tags.join(args.includes('--no-column') ? '\n' : '   ')
      }
      case 'describe':
        return describe ?? (args.includes('--always') ? '800c695' : undefined)
      case undefined:
      default:
        throw new Error(`unexpected git ${args.join(' ')}`)
    }
  }
}

describe('describeBuild', () => {
  it.each([
    ['the tagged commit, unchanged', { tagsAtHead: ['v1.2.0'] }, '1.2.0'],
    ['commits after the tag', { describe: 'v1.2.0-3-g800c695' }, '1.2.0+3.800c695'],
    ['no release tag yet', {}, '0.0.0+800c695'],
    ['a prerelease tag', { tagsAtHead: ['v2.0.0-rc.1'] }, '2.0.0-rc.1'],
    [
      'the tagged commit with edits',
      { tagsAtHead: ['v1.2.0'], changes: ' M app/x.ts' },
      '1.2.0+dirty',
    ],
    [
      'commits after the tag, with edits',
      { describe: 'v1.2.0-3-g800c695', changes: ' M app/x.ts' },
      '1.2.0+3.800c695.dirty',
    ],
    [
      'a release and its candidate on one commit',
      { tagsAtHead: ['v1.2.0-rc.1', 'v1.2.0'] },
      '1.2.0',
    ],
  ] satisfies [string, Repository, string][])('%s', (_, state, version) => {
    expect(describeBuild(repository(state))).toBe(version)
  })

  it.each(['tag', 'describe'])('refuses a clean version when git %s fails', (command) => {
    const git: Git = (args) => (args[0] === command ? undefined : repository({})(args))
    expect(() => describeBuild(git)).toThrow(new RegExp(command))
  })

  it('returns UNKNOWN_VERSION outside a repository', () => {
    expect(describeBuild(() => undefined)).toBe(UNKNOWN_VERSION)
  })

  it('throws on invalid or ambiguous release tags', () => {
    expect(() => describeBuild(repository({ tagsAtHead: ['v1.2'] }))).toThrow(/isn't a release tag/)
    expect(() => describeBuild(repository({ tagsAtHead: ['v1.2.0', 'v1.3.0'] }))).toThrow(
      /more than one release tag/,
    )
  })
})

describe('versionIn and packageName', () => {
  it('reads the page version meta tag and formats single-extension zip names', () => {
    const html = '<head><meta name="orders-version" content="1.2.0+3.800c695"></head>'
    expect(versionIn(html, 'orders')).toBe('1.2.0+3.800c695')
    expect(packageName('1.2.0+3.800c695.dirty', 'orders')).toBe(
      'orders-classic-page-1_2_0+3_800c695_dirty.zip',
    )
  })

  it('reads a genuine meta element with reordered and unquoted attributes', () => {
    const decoy = '<meta name="orders-version" content="9.9.9">'
    const html = `<!-- ${decoy} --><script>const example = '${decoy}'</script><meta CONTENT='1.2.0' name=orders-version>`
    expect(versionIn(html, 'orders')).toBe('1.2.0')
  })

  it('rejects path separators in package versions', () => {
    expect(() => packageName('1.0.0/bad', 'orders')).toThrow()
  })

  it('rejects missing or unsafe versions', () => {
    expect(versionIn('<head><title>Orders</title></head>', 'orders')).toBeUndefined()
    expect(
      versionIn('<meta name="orders-version" content="1.0.0/../../bad">', 'orders'),
    ).toBeUndefined()
  })
})

describe('savePackage', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  const makeReleaseDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'jde-classic-releases-'))
    dirs.push(dir)
    return dir
  }
  const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

  it.each([UNKNOWN_VERSION, '', ' ', '1.0.0/bad'])(
    'refuses %j before creating the release directory',
    (version) => {
      const parent = makeReleaseDir()
      expect(() => savePackage(join(parent, 'release'), version, bytes('zip'), 'orders')).toThrow()
      expect(readdirSync(parent)).toEqual([])
    },
  )

  it('writes a release once, treats identical bytes as unchanged, and refuses replacement', () => {
    const dir = makeReleaseDir()
    expect(savePackage(dir, '1.2.0', bytes('first'), 'orders')).toBe('written')
    expect(savePackage(dir, '1.2.0', bytes('first'), 'orders')).toBe('unchanged')
    expect(() => savePackage(dir, '1.2.0', bytes('other'), 'orders')).toThrow(/never replaced/)
    expect(readFileSync(join(dir, packageName('1.2.0', 'orders')), 'utf8')).toBe('first')
  })

  it('cleans up partial writes and allows dirty scratch builds to overwrite', () => {
    const dir = makeReleaseDir()
    const failingWrite = (path: string, data: Uint8Array): void => {
      writeFileSync(path, data.subarray(0, 2))
      throw new Error('ENOSPC')
    }
    expect(() => savePackage(dir, '1.2.0', bytes('full'), 'orders', failingWrite)).toThrow(/ENOSPC/)
    expect(readdirSync(dir)).toEqual([])

    expect(savePackage(dir, '1.2.0+dirty', bytes('v1'), 'orders')).toBe('written')
    expect(savePackage(dir, '1.2.0+dirty', bytes('v2'), 'orders')).toBe('written')
    expect(readFileSync(join(dir, packageName('1.2.0+dirty', 'orders')), 'utf8')).toBe('v2')
  })

  it('protects delivered releases even if a leftover partial link exists', () => {
    const dir = makeReleaseDir()
    savePackage(dir, '1.2.0', bytes('delivered'), 'orders')
    const release = join(dir, packageName('1.2.0', 'orders'))
    linkSync(release, join(dir, `.${packageName('1.2.0', 'orders')}.${process.pid}.partial`))
    expect(() => savePackage(dir, '1.2.0', bytes('other'), 'orders')).toThrow(/never replaced/)
  })
})
