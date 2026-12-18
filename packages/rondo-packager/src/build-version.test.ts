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
  /** Release tags on HEAD itself. */
  tagsAtHead?: string[]
  /** What `git describe` says, or undefined when there is no release tag behind HEAD. */
  describe?: string
  /** Release tags on the commit `describe` found; by default, just the tag it names. */
  tagsBehind?: string[]
  /** What `git status` lists. */
  changes?: string
}

/** A repository at commit 800c695. */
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
        // Without --no-column, `column.tag=always` lays the tags out side by side.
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

describe('a build’s version', () => {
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
      'a new file nobody has committed',
      { tagsAtHead: ['v1.2.0'], changes: '?? public/new.svg' },
      '1.2.0+dirty',
    ],
    ['no tag, with edits', { changes: ' M app/x.ts' }, '0.0.0+800c695.dirty'],
    [
      'a release and its candidate on one commit',
      { tagsAtHead: ['v1.2.0-rc.1', 'v1.2.0'] },
      '1.2.0',
    ],
    [
      'commits after a release that shares its commit with a candidate',
      { describe: 'v1.2.0-rc.1-1-g800c695', tagsBehind: ['v1.2.0-rc.1', 'v1.2.0'] },
      '1.2.0+1.800c695',
    ],
  ] satisfies [string, Repository, string][])('%s', (_, state, version) => {
    expect(describeBuild(repository(state))).toBe(version)
  })

  it('asks for new files outright, so a setting that hides them can’t make a release look clean', () => {
    const askedOutright = (args: readonly string[]) =>
      args.includes('--untracked-files=normal') && args.includes('--ignore-submodules=none')
    const hidingUntracked: Git = (args) => {
      if (args[0] === 'status') {
        return askedOutright(args) ? '?? public/new.svg' : ''
      }
      return repository({ tagsAtHead: ['v1.2.0'] })(args)
    }
    expect(describeBuild(hidingUntracked)).toBe('1.2.0+dirty')
  })

  it('a status git can’t read counts as edited, so it can’t pass as a release', () => {
    const git: Git = (args) =>
      args[0] === 'status' ? undefined : repository({ tagsAtHead: ['v1.2.0'] })(args)
    expect(describeBuild(git)).toBe('1.2.0+dirty')
  })

  it('outside a repository it is unknown, which packaging refuses', () => {
    expect(describeBuild(() => undefined)).toBe(UNKNOWN_VERSION)
  })

  it.each(['v1.2', 'v01.2.3', 'v1.2.3-01', 'v1.2.3-rc..1', 'v1.2.3-.'])(
    'the tag %s isn’t a SemVer release, so it is an error, not a guess',
    (tag) => {
      expect(() => describeBuild(repository({ tagsAtHead: [tag] }))).toThrow(/isn't a release tag/)
      expect(() => describeBuild(repository({ describe: `${tag}-3-g800c695` }))).toThrow(
        /isn't a release tag/,
      )
    },
  )

  it.each([
    ['two releases', ['v1.2.0', 'v1.3.0']],
    ['two candidates', ['v1.2.0-rc.1', 'v1.2.0-rc.2']],
  ])('%s on one commit is ambiguous, so it is an error', (_, tags) => {
    expect(() => describeBuild(repository({ tagsAtHead: tags }))).toThrow(
      /more than one release tag/,
    )
  })
})

describe('the version a built page carries', () => {
  it('is read from its meta tag', () => {
    const html = '<head><meta name="studio-version" content="1.2.0+3.800c695"></head>'
    expect(versionIn(html)).toBe('1.2.0+3.800c695')
  })

  it('supports any named Classic Page', () => {
    const html = '<head><meta name="orders-version" content="1.0.0"></head>'
    expect(versionIn(html, 'orders')).toBe('1.0.0')
    expect(packageName('1.0.0', 'orders')).toBe('orders-classic-page-1_0_0.zip')
  })

  it.each([
    ['missing', '<head><title>Rondo Studio</title></head>'],
    ['not a version', '<meta name="studio-version" content="1.2.0/../../outside">'],
  ])('is undefined when %s, so nothing is packaged under it', (_, html) => {
    expect(versionIn(html)).toBeUndefined()
  })

  it('names its package with one extension, since EnterpriseOne may hold the zip to that', () => {
    expect(packageName('1.2.0+3.800c695.dirty')).toBe(
      'studio-classic-page-1_2_0+3_800c695_dirty.zip',
    )
  })
})

describe('keeping packages', () => {
  const directories: string[] = []
  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })
  const releases = () => {
    const directory = mkdtempSync(join(tmpdir(), 'e1-pages-releases-'))
    directories.push(directory)
    return directory
  }
  const bytes = (text: string) => new TextEncoder().encode(text)

  it('a release is written once, and the same bytes again change nothing', () => {
    const directory = releases()
    expect(savePackage(directory, '1.2.0', bytes('first'))).toBe('written')
    expect(savePackage(directory, '1.2.0', bytes('first'))).toBe('unchanged')
  })

  it('a different build under a release’s version is refused, and the delivered zip stays', () => {
    const directory = releases()
    savePackage(directory, '1.2.0', bytes('delivered'))
    expect(() => savePackage(directory, '1.2.0', bytes('other'))).toThrow(/never replaced/)
    expect(readFileSync(join(directory, packageName('1.2.0')), 'utf8')).toBe('delivered')
  })

  it('a write that fails partway leaves nothing under the release’s name, so a retry can finish it', () => {
    const directory = releases()
    const fullDisk = (path: string, data: Uint8Array) => {
      writeFileSync(path, data.subarray(0, 2))
      throw new Error('ENOSPC: no space left on device')
    }
    expect(() => savePackage(directory, '1.2.0', bytes('complete'), fullDisk)).toThrow(/ENOSPC/)
    expect(readdirSync(directory)).toEqual([])
    expect(savePackage(directory, '1.2.0', bytes('complete'))).toBe('written')
    expect(readFileSync(join(directory, packageName('1.2.0')), 'utf8')).toBe('complete')
  })

  it('a temporary file left linked to a release can’t be written through to change it', () => {
    const directory = releases()
    savePackage(directory, '1.2.0', bytes('delivered'))
    const release = join(directory, packageName('1.2.0'))
    // What a cleanup that failed after publishing would leave: a second name for the release.
    linkSync(release, join(directory, `.${packageName('1.2.0')}.${process.pid}.partial`))
    expect(() => savePackage(directory, '1.2.0', bytes('other'))).toThrow(/never replaced/)
    expect(readFileSync(release, 'utf8')).toBe('delivered')
  })

  it('a saved package leaves only the zip behind', () => {
    const directory = releases()
    savePackage(directory, '1.2.0', bytes('complete'))
    expect(readdirSync(directory)).toEqual([packageName('1.2.0')])
  })

  it('a dirty build is scratch, so a newer one replaces it', () => {
    const directory = releases()
    savePackage(directory, '1.2.0+dirty', bytes('first'))
    expect(savePackage(directory, '1.2.0+dirty', bytes('second'))).toBe('written')
    expect(readFileSync(join(directory, packageName('1.2.0+dirty')), 'utf8')).toBe('second')
  })
})
