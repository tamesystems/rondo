import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import {
  gitAt,
  packageName,
  readBuildVersion,
  savePackage,
  versionIn,
} from '../packages/rondo-packager/src/index.ts'
import {
  verifyQualificationStatementSignature,
  type InTotoQualificationStatement,
  type SignedQualificationEnvelope,
} from './release-admission.ts'
import {
  alreadyReleased,
  buildReleaseEvidenceManifest,
  copyDirectory,
  ignitionModlFilename,
  ignitionModlVersion,
  latestFinal,
  mustGitAt,
  nextVersion,
  parseRequest,
  placeCopy,
  releaseNotes,
  runRelease,
  type ReleaseEvidenceManifest,
  type Tools,
} from './release.ts'

describe('what a release command asks for', () => {
  const options = { candidate: false, dryRun: false, noCopy: false }
  it.each([
    [[], { action: 'status', ...options }],
    [['patch'], { action: 'release', bump: 'patch', ...options }],
    [['minor', '--rc'], { action: 'release', bump: 'minor', ...options, candidate: true }],
    [['--dry-run', 'major'], { action: 'release', bump: 'major', ...options, dryRun: true }],
    [['patch', '--no-copy'], { action: 'release', bump: 'patch', ...options, noCopy: true }],
    [['finish'], { action: 'finish', ...options }],
  ])('%j', (args, request) => {
    expect(parseRequest(args)).toEqual(request)
  })

  it.each([
    [['pacth']],
    [['patch', 'minor']],
    [['--rc']],
    [['--dry-run']],
    [['--force']],
    [['finish', '--rc']],
  ])('%j is refused with the usage, not guessed at', (args) => {
    expect(parseRequest(args)).toEqual(expect.stringContaining('Usage: pnpm release'))
  })
})

describe('the next version', () => {
  it.each([
    ['the first patch', [], 'patch', false, '0.0.1'],
    ['the first major, for a 1.0.0', [], 'major', false, '1.0.0'],
    ['a patch', ['1.0.0', '1.2.0', '1.1.9'], 'patch', false, '1.2.1'],
    ['a minor resets the patch', ['1.2.3'], 'minor', false, '1.3.0'],
    ['a major resets both', ['1.2.3'], 'major', false, '2.0.0'],
    ['numbers, not text, decide the newest', ['1.9.0', '1.10.0'], 'patch', false, '1.10.1'],
    ['candidates don’t move the base', ['1.2.0', '1.3.0-rc.2'], 'patch', false, '1.2.1'],
    ['the first candidate', ['1.2.0'], 'minor', true, '1.3.0-rc.1'],
    ['the next candidate', ['1.2.0', '1.3.0-rc.1', '1.3.0-rc.2'], 'minor', true, '1.3.0-rc.3'],
    [
      'candidates are counted as numbers',
      ['1.2.0', '1.3.0-rc.9', '1.3.0-rc.10'],
      'minor',
      true,
      '1.3.0-rc.11',
    ],
    ['the release after its candidates', ['1.2.0', '1.3.0-rc.2'], 'minor', false, '1.3.0'],
    ['other prereleases aren’t candidates', ['1.2.0', '1.3.0-beta'], 'minor', true, '1.3.0-rc.1'],
  ] as const)('%s', (_, versions, bump, candidate, version) => {
    expect(nextVersion(versions, bump, candidate)).toBe(version)
  })

  it('the newest final release ignores prereleases', () => {
    expect(latestFinal(['1.2.0', '2.0.0-rc.1'])).toBe('1.2.0')
    expect(latestFinal([])).toBe('0.0.0')
  })

  it('stamps Ignition .modl versions cleanly for both final releases and RCs', () => {
    expect(ignitionModlVersion('1.4.2')).toBe('1.4.2')
    expect(ignitionModlVersion('1.4.2-rc.3')).toBe('1.4.2')
    expect(ignitionModlFilename('1.4.2', true)).toBe('E1Stacks-1.4.2.modl')
    expect(ignitionModlFilename('1.4.2-rc.3', false)).toBe('E1Stacks-1.4.2-rc.3.unsigned.modl')
  })
})

describe('a commit that is already released', () => {
  it.each([
    ['an untagged commit takes any version', undefined, '1.3.0', true],
    ['a candidate’s commit becomes its release', '1.3.0-rc.2', '1.3.0', true],
    ['a release isn’t released again', '1.2.0', '1.2.1', false],
    ['a candidate’s commit isn’t another candidate', '1.3.0-rc.1', '1.3.0-rc.2', false],
    ['a candidate’s commit isn’t a different release', '1.3.0-rc.1', '1.2.1', false],
  ])('%s', (_, atHead, version, allowed) => {
    expect(alreadyReleased(atHead, version) === undefined).toBe(allowed)
  })
})

describe('release notes', () => {
  it('list each commit since the last release, under the version', () => {
    expect(releaseNotes('1.2.1', ['Fix the date column', '# Not a comment'])).toBe(
      'E1 Pages 1.2.1\n\n- Fix the date column\n- # Not a comment\n',
    )
  })

  it('say so when there are no commits', () => {
    expect(releaseNotes('1.3.0', [])).toContain('No changes since the last release.')
  })
})

describe('a release, against a real repository', () => {
  let suiteDir = ''
  let templateRoot = ''
  let nextRepoId = 0

  beforeAll(() => {
    suiteDir = mkdtempSync(join(tmpdir(), 'e1-pages-release-suite-'))
    templateRoot = join(suiteDir, 'template')
    mkdirSync(templateRoot, { recursive: true })
    const templateGit = mustGitAt(templateRoot)
    templateGit(['init', '--quiet', '--initial-branch=main'])
    for (const [key, value] of [
      ['user.name', 'Tester'],
      ['user.email', 'tester@example.com'],
      ['commit.gpgsign', 'false'],
      ['tag.gpgsign', 'false'],
    ]) {
      templateGit(['config', key!, value!])
    }
    writeFileSync(join(templateRoot, '.gitignore'), 'apps/*/dist/\ndist/\nrelease/\n.env.local\n')
    writeFileSync(join(templateRoot, 'change.txt'), 'First change\n')
    mkdirSync(join(templateRoot, 'docs', 'verifiability'), { recursive: true })
    writeFileSync(
      join(templateRoot, 'docs', 'verifiability', 'guarantee-evidence.json'),
      JSON.stringify(
        {
          version: 1,
          entries: ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9', 'M10', 'M11'].map(
            (id) => ({ id, title: `Guarantee ${id}` }),
          ),
        },
        null,
        2,
      ),
    )
    templateGit(['add', '-A'])
    templateGit(['commit', '--quiet', '-m', 'First change'])
  })

  afterAll(() => {
    if (suiteDir !== '') {
      rmSync(suiteDir, { recursive: true, force: true })
    }
  })

  const temporary = (prefix: string) => {
    const directory = join(suiteDir, `${prefix}${++nextRepoId}`)
    mkdirSync(directory, { recursive: true })
    return directory
  }

  interface Setup {
    /** What the checks do, such as moving HEAD; false fails them. */
    readonly checks?: (root: string) => boolean
    readonly stepFails?: string
    readonly buildFails?: boolean
    /** The package step saves its zip, then reports failure, as a crash just after would. */
    readonly packageFailsAfterSaving?: boolean
    /** The version the build says it made, when it isn't the one git gives. */
    readonly builtVersion?: string
    /** What happens while the build runs, such as an edit. */
    readonly duringBuild?: (root: string) => void
    /** Changes what git answers, to make one command fail. */
    readonly gitFails?: (args: readonly string[]) => boolean
    readonly copyTo?: string
  }

  function repository(setup: Setup = {}) {
    const root = join(suiteDir, `repo-${++nextRepoId}`)
    cpSync(templateRoot, root, { recursive: true })
    const share = setup.copyTo ?? temporary('share-')
    const realGit = gitAt(root)
    const realMust = mustGitAt(root)
    const shell = (args: string[]) => realMust(args)
    const commit = (subject: string) => {
      writeFileSync(join(root, 'change.txt'), `${subject}\n`)
      shell(['add', '-A'])
      shell(['commit', '--quiet', '-m', subject])
    }
    const output: string[] = []
    const ran: string[] = []
    const fails = setup.gitFails ?? (() => false)
    const tools: Tools = {
      root,
      git: (args) => (fails(args) ? undefined : realGit(args)),
      must: (args) => {
        if (fails(args)) {
          throw new Error(`git ${args.join(' ')} failed: injected`)
        }
        return realMust(args)
      },
      run: (step) => {
        ran.push(step.label)
        if (step.label === setup.stepFails) {
          return false
        }
        if (step.label === 'Build') {
          // The real version logic, so the tag is what names the build.
          mkdirSync(join(root, 'apps', 'studio', 'dist'), { recursive: true })
          const version = setup.builtVersion ?? readBuildVersion(root)
          setup.duringBuild?.(root)
          writeFileSync(
            join(root, 'apps', 'studio', 'dist', 'home.html'),
            `<meta name="studio-version" content="${version}">`,
          )
          return setup.buildFails !== true
        }
        if (step.label === 'Package') {
          const version = versionIn(
            readFileSync(join(root, 'apps', 'studio', 'dist', 'home.html'), 'utf8'),
            'studio',
          )!
          savePackage(join(root, 'release'), version, new TextEncoder().encode(`zip of ${version}`))
          return setup.packageFailsAfterSaving !== true
        }
        return setup.checks?.(root) ?? true
      },
      write: (text) => output.push(text),
      env: { E1_PAGES_RELEASE_COPY_DIR: share },
    }
    const tags = () => shell(['tag', '--list']).split('\n').filter(Boolean)
    const release = (args: string[]) => {
      const request = parseRequest(args)
      if (typeof request === 'string') {
        throw new Error(request)
      }
      return runRelease(tools, request)
    }
    return { root, share, shell, commit, tags, release, output, tools, ran }
  }

  it('tags the checked commit with its notes, packages it, and copies the zip and checksum', () => {
    const repo = repository()
    repo.commit('Second change')
    expect(repo.release(['major'])).toBe(0)
    expect(repo.tags()).toEqual(['v1.0.0'])
    expect(repo.shell(['tag', '-l', '--format=%(contents)', 'v1.0.0'])).toBe(
      'E1 Pages 1.0.0\n\n- First change\n- Second change',
    )
    const zip = packageName('1.0.0')
    expect(readFileSync(join(repo.share, zip), 'utf8')).toBe('zip of 1.0.0')
    expect(readFileSync(join(repo.share, `${zip}.sha256`), 'utf8')).toMatch(
      new RegExp(`^[0-9a-f]{64}  ${zip.replaceAll('.', '\\.')}\\n$`),
    )
    expect(readdirSync(repo.share)).toEqual([zip, `${zip}.sha256`])
  })

  it('refuses to tag when pre-tag SLSA digest admission fails (missing or incomplete guarantee evidence)', () => {
    const repo = repository()
    writeFileSync(
      join(repo.root, 'docs', 'verifiability', 'guarantee-evidence.json'),
      JSON.stringify({ version: 1, entries: [{ id: 'M1', title: 'Only M1' }] }),
    )
    repo.shell(['add', '-A'])
    repo.shell(['commit', '--quiet', '-m', 'Incomplete evidence'])
    expect(() => repo.release(['major'])).toThrow(/Release admission refused before tagging/)
    expect(repo.tags()).toEqual([])
  })

  it('signs and verifies Ed25519 qualification statements, refuses partial/missing required signing env, and refuses finish receipt fabrication', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }) as string
    const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
    const repo = repository()
    const request = parseRequest(['major'])
    if (typeof request === 'string') {
      throw new Error(request)
    }

    // 1. Partial signing config (1 of 3 env vars) MUST fail closed before tagging
    expect(() =>
      runRelease(
        { ...repo.tools, env: { ...repo.tools.env, RONDO_RELEASE_SIGNING_KEY_ID: 'only-one' } },
        request,
      ),
    ).toThrow(/Incomplete release signing configuration/)
    expect(repo.tags()).toEqual([])

    // 2. RONDO_RELEASE_REQUIRE_SIGNATURE=1 without keys MUST fail closed before tagging
    expect(() =>
      runRelease(
        { ...repo.tools, env: { ...repo.tools.env, RONDO_RELEASE_REQUIRE_SIGNATURE: '1' } },
        request,
      ),
    ).toThrow(/RONDO_RELEASE_REQUIRE_SIGNATURE=1/)
    expect(repo.tags()).toEqual([])

    // 3. Full Ed25519 signing emits verifiable sig.json matching release-qualification-statement.json
    const signedTools = {
      ...repo.tools,
      env: {
        ...repo.tools.env,
        RONDO_RELEASE_REQUIRE_SIGNATURE: '1',
        RONDO_RELEASE_SIGNING_PRIVATE_KEY_PEM: privateKeyPem,
        RONDO_RELEASE_SIGNING_PUBLIC_KEY_PEM: publicKeyPem,
        RONDO_RELEASE_SIGNING_KEY_ID: 'rel-ed25519-2026',
      },
    }
    expect(runRelease(signedTools, request)).toBe(0)
    const sigPath = join(repo.root, 'release', 'release-qualification-statement.sig.json')
    const stmtPath = join(repo.root, 'release', 'release-qualification-statement.json')
    const sig = JSON.parse(readFileSync(sigPath, 'utf8')) as SignedQualificationEnvelope
    const stmt = JSON.parse(readFileSync(stmtPath, 'utf8')) as unknown
    expect(sig.keyId).toBe('rel-ed25519-2026')
    expect(sig.algorithm).toBe('ed25519')
    expect(sig.statement).toEqual(stmt)
    expect(verifyQualificationStatementSignature(sig, publicKeyPem)).toBe(true)
    expect(sig.statement.predicate.gateReceipts.every((r) => Boolean(r.inputDigest))).toBe(true)

    // 4a. `finish` on a manually tagged commit with an unverified pre-existing zip MUST refuse BEFORE signing
    const tamperedRepo = repository({ checks: () => true })
    tamperedRepo.shell(['tag', '-a', 'v1.0.0', '-m', 'manual tag'])
    mkdirSync(join(tamperedRepo.root, 'release'), { recursive: true })
    writeFileSync(join(tamperedRepo.root, 'release', packageName('1.0.0')), 'unverified zip bytes')
    const finishReq = parseRequest(['finish'])
    if (typeof finishReq === 'string') {
      throw new Error(finishReq)
    }
    expect(() => runRelease(tamperedRepo.tools, finishReq)).toThrow(
      /Release finish refused: pre-existing .* has no qualified artifact receipt/,
    )

    // 4b. `finish` after a qualified release whose zip bytes were later tampered (even if .sha256 deleted!) MUST refuse
    writeFileSync(join(repo.root, 'release', packageName('1.0.0')), 'tampered after release')
    rmSync(join(repo.root, 'release', `${packageName('1.0.0')}.sha256`), { force: true })
    expect(() =>
      runRelease(
        {
          ...repo.tools,
          env: {
            ...repo.tools.env,
            RONDO_RELEASE_PRIVATE_KEY_PEM: privateKeyPem,
            RONDO_RELEASE_PUBLIC_KEY_PEM: publicKeyPem,
            RONDO_RELEASE_KEY_ID: 'rel-ed25519-2026',
            RONDO_RELEASE_REQUIRE_SIGNATURE: '1',
          },
        },
        finishReq,
      ),
    ).toThrow(/does not match the qualified artifact digest/)

    // 4c. `finish` on a manually tagged commit with no zip and failing checks MUST re-run checks (never fabricate passed)
    const manualRepo = repository({ checks: () => false })
    manualRepo.shell(['tag', '-a', 'v1.0.0', '-m', 'manual tag'])
    expect(() => runRelease(manualRepo.tools, finishReq)).toThrow(/Nothing was released/)
  })

  it.each([
    'Theme tokens, WCAG contrast, and audit',
    'JDE AIS fixture drift',
    'Formal statechart protocols',
    'One effect gateway ratchet',
    'Ecosystem SDK build',
    'Ecosystem API reports',
    'Browser component tests',
    'Cross-component producer/consumer contract matrix',
    'Black-box E2E journeys against immutable dist build receipts',
    'Feature inventory coverage gate and pending ratchet',
    'Built production dist sentinel scan',
    'Package API inventory completeness gate (packed tarballs)',
    'Guarantee evidence map',
    'Per-lane hermetic confidence report',
    'Ignition Gateway Java JUnit 5 safety & CAS tests',
    'Deterministic browser qualification scenarios',
    'Changed safety mutations',
    'Changed Tier-0 AST mutation ratchet',
    'Browser smoke and production config',
  ])('a failed %s gate prevents delivery', (stepFails) => {
    const repo = repository({ stepFails })
    expect(() => repo.release(['patch'])).toThrow()
    expect(repo.ran).toContain(stepFails)
    expect(repo.tags()).toEqual([])
    expect(existsSync(join(repo.root, 'release', 'stacks-classic-page-0.0.1.zip'))).toBe(false)
  })

  it('runs the full unified check registry before tagging and smoke between build and package', () => {
    const repo = repository()
    expect(repo.release(['patch'])).toBe(0)
    expect(repo.ran).toEqual([
      'Format, lint, and types',
      'Theme tokens, WCAG contrast, and audit',
      'JDE AIS fixture drift',
      'Formal statechart protocols',
      'One effect gateway ratchet',
      'Ecosystem SDK build',
      'Ecosystem API reports',
      'Ecosystem packed tarball smokes',
      'Tests',
      'Browser component tests',
      'Cross-component producer/consumer contract matrix',
      'Black-box E2E journeys against immutable dist build receipts',
      'Feature inventory coverage gate and pending ratchet',
      'Built production dist sentinel scan',
      'Package API inventory completeness gate (packed tarballs)',
      'Guarantee evidence map',
      'Per-lane hermetic confidence report',
      'Ignition Gateway strict CAS & fencing conformance',
      'Ignition Gateway Java JUnit 5 safety & CAS tests',
      'Deterministic browser qualification scenarios',
      'Changed safety mutations',
      'Changed Tier-0 AST mutation ratchet',
      'Build',
      'Browser smoke and production config',
      'Package',
    ])
  })

  it('a commit made while the checks run is not what gets released', () => {
    let committed = false
    const repo = repository({
      checks: (root) => {
        if (!committed) {
          committed = true
          writeFileSync(join(root, 'change.txt'), 'later\n')
          mustGitAt(root)(['commit', '--quiet', '-am', 'Made during the checks'])
        }
        return true
      },
    })
    expect(() => repo.release(['patch'])).toThrow(/changed while the checks ran[\s\S]*HEAD moved/)
    expect(repo.tags()).toEqual([])
  })

  it('failing checks tag nothing', () => {
    const repo = repository({ checks: () => false })
    expect(() => repo.release(['patch'])).toThrow(/Nothing was released/)
    expect(repo.tags()).toEqual([])
  })

  it('a failed build removes its tag, and says so', () => {
    const repo = repository({ buildFails: true })
    expect(() => repo.release(['patch'])).toThrow(/The tag v0\.0\.1 was removed/)
    expect(repo.tags()).toEqual([])
  })

  it('a tag that can’t be removed is reported as still there, with the way out', () => {
    const repo = repository({
      buildFails: true,
      gitFails: (args) => args[0] === 'tag' && args[1] === '-d',
    })
    expect(() => repo.release(['patch'])).toThrow(/couldn't be removed[\s\S]*pnpm release finish/)
    expect(repo.tags()).toEqual(['v0.0.1'])
  })

  it('a release interrupted after its tag is completed by finish', () => {
    const repo = repository()
    repo.shell(['tag', '-a', 'v1.0.0', '-m', 'E1 Pages 1.0.0'])
    expect(() => repo.release(['patch'])).toThrow(
      /already released as 1\.0\.0[\s\S]*pnpm release finish/,
    )
    expect(repo.release(['finish'])).toBe(0)
    expect(readdirSync(repo.share)).toContain(packageName('1.0.0'))
  })

  it('a copy folder that can’t be reached stops the release before any tag', () => {
    const repo = repository({ copyTo: join(tmpdir(), 'e1-pages-not-connected', randomUUID()) })
    expect(() => repo.release(['patch'])).toThrow(/isn't a folder this machine can reach/)
    expect(repo.tags()).toEqual([])
  })

  it('a failed copy keeps the release, and finish copies it once the problem is fixed', () => {
    const repo = repository()
    writeFileSync(join(repo.share, packageName('0.0.1')), 'something else')
    expect(repo.release(['patch'])).toBe(1)
    expect(repo.tags()).toEqual(['v0.0.1'])
    expect(repo.output.join('')).toMatch(
      /The copy failed[\s\S]*never replaced[\s\S]*pnpm release finish/,
    )
    rmSync(join(repo.share, packageName('0.0.1')))
    expect(repo.release(['finish'])).toBe(0)
    expect(readFileSync(join(repo.share, packageName('0.0.1')), 'utf8')).toBe('zip of 0.0.1')
  })

  it('a candidate’s commit becomes its release, built as the release', () => {
    const repo = repository()
    expect(repo.release(['minor', '--rc'])).toBe(0)
    expect(repo.release(['minor'])).toBe(0)
    expect(repo.tags()).toEqual(['v0.1.0', 'v0.1.0-rc.1'])
    expect(readFileSync(join(repo.root, 'release', packageName('0.1.0')), 'utf8')).toBe(
      'zip of 0.1.0',
    )
  })

  it('the newest release on another branch is refused as a base, not built on', () => {
    const repo = repository()
    repo.shell(['switch', '--quiet', '-c', 'other'])
    repo.commit('Only on the other branch')
    repo.shell(['tag', '-a', 'v2.0.0', '-m', 'E1 Pages 2.0.0'])
    repo.shell(['switch', '--quiet', 'main'])
    repo.commit('On main')
    expect(() => repo.release(['patch'])).toThrow(/v2\.0\.0, isn't in this branch's history/)
    expect(repo.tags()).toEqual(['v2.0.0'])
  })

  it('a tag listing git fails to give stops the release, rather than reading as no releases', () => {
    const repo = repository({ gitFails: (args) => args[0] === 'tag' && args.includes('--list') })
    expect(() => repo.release(['patch'])).toThrow(/git tag .* failed/)
    expect(repo.tags()).toEqual([])
  })

  it('an unquoted # in the copy setting is refused, since it would shorten the path', () => {
    const repo = repository()
    writeFileSync(join(repo.root, '.env.local'), 'E1_PAGES_RELEASE_COPY_DIR=C:\\Releases#1\n')
    expect(() => copyDirectory({ ...repo.tools, env: {} })).toThrow(/single quotes/)
    writeFileSync(
      join(repo.root, '.env.local'),
      'export E1_PAGES_RELEASE_COPY_DIR=C:\\Releases#1\n',
    )
    expect(() => copyDirectory({ ...repo.tools, env: {} })).toThrow(/single quotes/)
    writeFileSync(join(repo.root, '.env.local'), "E1_PAGES_RELEASE_COPY_DIR='C:\\Releases#1'\n")
    expect(copyDirectory({ ...repo.tools, env: {} })).toBe('C:\\Releases#1')
  })

  it('status points at finish when the tag here has no zip', () => {
    const repo = repository()
    repo.shell(['tag', '-a', 'v1.0.0', '-m', 'E1 Pages 1.0.0'])
    expect(repo.release([])).toBe(0)
    expect(repo.output.join('')).toMatch(
      /1\.0\.0 is tagged here but has no zip\. Run: pnpm release finish/,
    )
  })

  it('an edit made while it builds is not packaged under the version, and the tag goes', () => {
    const repo = repository({
      duringBuild: (root) => writeFileSync(join(root, 'change.txt'), 'edited during the build\n'),
    })
    expect(() => repo.release(['patch'])).toThrow(
      /changed while it built[\s\S]*v0\.0\.1 was removed/,
    )
    expect(repo.tags()).toEqual([])
    const releases = join(repo.root, 'release')
    expect(existsSync(releases) ? readdirSync(releases) : []).toEqual([])
  })

  it('a build that comes out as another version is not released', () => {
    const repo = repository({ builtVersion: '0.0.1+dirty' })
    expect(() => repo.release(['patch'])).toThrow(
      /came out as 0\.0\.1\+dirty, not 0\.0\.1[\s\S]*was removed/,
    )
    expect(repo.tags()).toEqual([])
  })

  it('once the zip is saved the release stands, even if its checksum can’t be written', () => {
    const repo = repository()
    mkdirSync(join(repo.root, 'release', `${packageName('0.0.1')}.sha256`), { recursive: true })
    expect(repo.release(['patch'])).toBe(1)
    expect(repo.tags()).toEqual(['v0.0.1'])
    expect(repo.output.join('')).toMatch(
      /couldn't be written[\s\S]*The release stands[\s\S]*pnpm release finish/,
    )
  })

  it('finish copies a saved zip without rebuilding it, from a checkout of its tag', () => {
    const saved = repository()
    saved.release(['patch', '--no-copy'])
    saved.commit('Later work')
    saved.shell(['switch', '--quiet', '--detach', 'v0.0.1'])
    const rebuildFails: Tools = { ...saved.tools, run: () => false }
    expect(
      runRelease(rebuildFails, {
        action: 'finish',
        candidate: false,
        dryRun: false,
        noCopy: false,
      }),
    ).toBe(0)
    expect(readFileSync(join(saved.share, packageName('0.0.1')), 'utf8')).toBe('zip of 0.0.1')
  })

  it('a copy left incomplete by an interruption is refused, with how to clear it', () => {
    const repo = repository()
    writeFileSync(join(repo.share, packageName('0.0.1')), 'zip of')
    expect(repo.release(['patch'])).toBe(1)
    expect(repo.output.join('')).toMatch(
      /If an earlier copy was interrupted, it's incomplete: remove it/,
    )
    expect(readFileSync(join(repo.share, packageName('0.0.1')), 'utf8')).toBe('zip of')
  })

  it('a release-tag lookup git fails to answer stops the release, rather than reading as no tag', () => {
    const repo = repository()
    repo.shell(['tag', '-a', 'v1.0.0', '-m', 'E1 Pages 1.0.0'])
    const lookupFails: Tools = {
      ...repo.tools,
      must: (args) => {
        if (args[0] === 'tag' && args.includes('--points-at')) {
          throw new Error('git tag --points-at failed: injected')
        }
        return mustGitAt(repo.root)(args)
      },
    }
    expect(() =>
      runRelease(lookupFails, {
        action: 'release',
        bump: 'patch',
        candidate: false,
        dryRun: false,
        noCopy: false,
      }),
    ).toThrow(/--points-at failed/)
    expect(repo.tags()).toEqual(['v1.0.0'])
  })

  it('a failure after the zip is saved keeps the tag, and points at finish', () => {
    const repo = repository({ packageFailsAfterSaving: true })
    expect(() => repo.release(['patch'])).toThrow(
      /was saved, so the release stands with its tag[\s\S]*pnpm release finish/,
    )
    expect(repo.tags()).toEqual(['v0.0.1'])
    expect(repo.release(['finish'])).toBe(0)
    expect(readdirSync(repo.share)).toContain(packageName('0.0.1'))
  })

  it('P0-2: a failed package step against a pre-existing stale zip untags and never qualifies the stale archive', () => {
    const repo = repository({ stepFails: 'Package' })
    mkdirSync(join(repo.root, 'release'), { recursive: true })
    writeFileSync(join(repo.root, 'release', packageName('0.0.1')), 'stale pre-existing zip bytes')
    expect(() => repo.release(['patch'])).toThrow(/tag v0\.0\.1 was removed/)
    expect(repo.tags()).toEqual([])
    const releaseFiles = readdirSync(join(repo.root, 'release'))
    expect(releaseFiles.some((f) => f.startsWith('.qualified-artifact.'))).toBe(false)
  })

  it('finish refuses a zip that no longer matches its checksum, rather than vouching for it', () => {
    const repo = repository()
    expect(repo.release(['patch', '--no-copy'])).toBe(0)
    writeFileSync(join(repo.root, 'release', packageName('0.0.1')), 'changed after release')
    expect(repo.release(['finish'])).toBe(1)
    expect(repo.output.join('')).toMatch(/doesn't match studio-classic-page-0_0_1\.zip\.sha256/)
    expect(readdirSync(repo.share)).toEqual([])
  })

  describe('the release evidence manifest', () => {
    const digest = (text: string) => createHash('sha256').update(text).digest('hex')
    const entry = (path: string, kind: string, text: string) => ({
      path,
      kind,
      sha256: digest(text),
      bytes: Buffer.byteLength(text),
    })
    const APK = 'release/e1-player-android-signed-release.apk'
    const TGZ = 'release/packages/tamesystems-jde-wire-1.0.0.tgz'

    /** A repository whose release also delivers an APK and a package tarball. */
    function repositoryWithArtifacts(setup: Setup = {}) {
      const repo = repository(setup)
      mkdirSync(join(repo.root, 'release', 'packages'), { recursive: true })
      writeFileSync(join(repo.root, APK), 'apk bytes')
      writeFileSync(join(repo.root, TGZ), 'tarball bytes')
      const tools: Tools = {
        ...repo.tools,
        env: { ...repo.tools.env, E1_RELEASE_ARTIFACTS: `${APK}, ${TGZ}` },
      }
      const run = (args: string[], withTools = tools) => {
        const request = parseRequest(args)
        if (typeof request === 'string') {
          throw new Error(request)
        }
        return runRelease(withTools, request)
      }
      return { ...repo, tools, run }
    }

    const readRelease = <T>(root: string, name: string): T =>
      JSON.parse(readFileSync(join(root, 'release', name), 'utf8')) as T
    const manifestOf = (root: string) =>
      readRelease<ReleaseEvidenceManifest>(root, 'release-evidence-manifest.json')
    const subjectsOf = (root: string) =>
      readRelease<InTotoQualificationStatement>(root, 'release-qualification-statement.json')
        .subject.map((subject) => ({
          path: subject.name,
          sha256: subject.digest.sha256,
          bytes: subject.bytes,
        }))
        .toSorted((a, b) => a.path.localeCompare(b.path))

    it('lists the digest of every delivered artifact, and the signed statement covers the same ones', () => {
      const repo = repositoryWithArtifacts()
      expect(repo.run(['patch'])).toBe(0)
      const manifest = manifestOf(repo.root)
      expect(manifest).toMatchObject({
        schema: 'rondo-release-evidence-v1',
        version: '0.0.1',
        commit: repo.shell(['rev-parse', 'HEAD']),
      })
      expect(manifest.artifacts).toEqual([
        entry(`release/${packageName('0.0.1')}`, 'classic-page-zip', 'zip of 0.0.1'),
        entry(APK, 'android-apk', 'apk bytes'),
        entry(TGZ, 'npm-tarball', 'tarball bytes'),
      ])
      expect(manifest.releaseChecks).toContain('browser-ltl')
      expect(manifest.releaseChecks).toContain('ignition-gateway-tests')
      expect(subjectsOf(repo.root)).toEqual(
        manifest.artifacts
          .map(({ path, sha256, bytes }) => ({ path, sha256, bytes }))
          .toSorted((a, b) => a.path.localeCompare(b.path)),
      )
    })

    it('still lists every artifact after finish, even when finish is not told about them', () => {
      const repo = repositoryWithArtifacts()
      expect(repo.run(['patch'])).toBe(0)
      const before = manifestOf(repo.root).artifacts
      expect(before).toHaveLength(3)
      rmSync(join(repo.root, 'release', 'release-evidence-manifest.json'))
      expect(repo.release(['finish'])).toBe(0)
      expect(manifestOf(repo.root).artifacts).toEqual(before)
    })

    it('lists the Ignition module a release was qualified with', () => {
      const repo = repository()
      expect(repo.release(['patch'])).toBe(0)
      const commit = repo.shell(['rev-parse', 'HEAD'])
      const short = commit.slice(0, 12)
      const name = ignitionModlFilename('0.0.1', true)
      writeFileSync(join(repo.root, 'release', name), 'modl bytes')
      const receipt = `.qualified-artifact.${short}.json`
      writeFileSync(
        join(repo.root, 'release', receipt),
        JSON.stringify({
          ...readRelease<Record<string, unknown>>(repo.root, receipt),
          modlName: name,
          modlSha256: digest('modl bytes'),
        }),
      )
      const gates = `.gate-receipts.${short}.json`
      const saved = readRelease<{ readonly receipts: readonly unknown[] }>(repo.root, gates)
      writeFileSync(
        join(repo.root, 'release', gates),
        JSON.stringify({
          commit,
          receipts: [
            ...saved.receipts,
            { id: 'ignition-modl-build', status: 'passed', exitCode: 0, inputDigest: commit },
          ],
        }),
      )
      expect(repo.release(['finish'])).toBe(0)
      expect(manifestOf(repo.root).artifacts).toEqual([
        entry(`release/${packageName('0.0.1')}`, 'classic-page-zip', 'zip of 0.0.1'),
        entry(`release/${name}`, 'ignition-modl', 'modl bytes'),
      ])
    })

    it.each([
      ['a missing file', 'release/missing.apk', /release\/missing\.apk.*missing/],
      ['a folder', 'release/packages', /release\/packages.*not a release artifact/],
      ['a file that is no artifact', 'change.txt', /change\.txt.*not a release artifact/],
    ])('refuses %s before any check runs, and tags nothing', (_, path, reason) => {
      const repo = repositoryWithArtifacts()
      const tools: Tools = {
        ...repo.tools,
        env: { ...repo.tools.env, E1_RELEASE_ARTIFACTS: path },
      }
      expect(() => repo.run(['patch'], tools)).toThrow(reason)
      expect(repo.ran).toEqual([])
      expect(repo.tags()).toEqual([])
    })

    it('removes the tag and writes no manifest when an artifact disappears during the release', () => {
      const repo = repositoryWithArtifacts({
        duringBuild: (root) => rmSync(join(root, APK)),
      })
      expect(() => repo.run(['patch'])).toThrow(/signed-release\.apk.*missing[\s\S]*was removed/)
      expect(repo.tags()).toEqual([])
      expect(existsSync(join(repo.root, 'release', 'release-evidence-manifest.json'))).toBe(false)
    })

    it.each([
      ['changed', (path: string) => writeFileSync(path, 'other bytes')],
      ['missing', (path: string) => rmSync(path)],
    ])('finish refuses an artifact that is %s since the release was qualified', (_, damage) => {
      const repo = repositoryWithArtifacts()
      expect(repo.run(['patch', '--no-copy'])).toBe(0)
      damage(join(repo.root, TGZ))
      expect(repo.run(['finish'])).toBe(1)
      expect(repo.output.join('')).toMatch(/tamesystems-jde-wire-1\.0\.0\.tgz.*missing or changed/)
      expect(readdirSync(repo.share)).toEqual([])
    })

    it('finish refuses an artifact the release was not qualified with', () => {
      const repo = repositoryWithArtifacts()
      expect(repo.release(['patch', '--no-copy'])).toBe(0)
      expect(repo.run(['finish'])).toBe(1)
      expect(repo.output.join('')).toMatch(/signed-release\.apk.*was not qualified with 0\.0\.1/)
      expect(readdirSync(repo.share)).toEqual([])
    })

    it('is never built from a missing artifact or from none', () => {
      const repo = repositoryWithArtifacts()
      const build = (artifactPaths: string[]) =>
        buildReleaseEvidenceManifest({
          root: repo.root,
          version: '0.0.1',
          commit: 'abc1234',
          artifactPaths,
        })
      expect(build([join(repo.root, APK)]).artifacts).toHaveLength(1)
      expect(() => build([join(repo.root, APK), join(repo.root, 'release', 'gone.modl')])).toThrow(
        /gone\.modl/,
      )
      expect(() => build([])).toThrow(/no artifacts/)
    })
  })

  it('a second release in the same clone waits its turn', () => {
    const repo = repository()
    mkdirSync(join(repo.root, 'release'), { recursive: true })
    writeFileSync(join(repo.root, 'release', '.release.lock'), '4242\n')
    expect(() => repo.release(['patch'])).toThrow(
      /Another release is running here \(process 4242\)[\s\S]*tasklist/,
    )
    expect(repo.tags()).toEqual([])
  })
})

describe('copying to the backup folder', () => {
  it('a copy that fails never deletes what was already there', () => {
    const directory = mkdtempSync(join(tmpdir(), 'e1-pages-copy-'))
    try {
      const missing = join(directory, 'gone', 'release.zip')
      writeFileSync(join(directory, 'release.zip'), 'delivered earlier')
      expect(() => placeCopy(missing, directory)).toThrow()
      expect(readFileSync(join(directory, 'release.zip'), 'utf8')).toBe('delivered earlier')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
