// Packed-tarball consumer witness suite covering all 44 runtime exports across
// `@tamesystems/jde-jas` (4) and `@tamesystems/jde-classic-page` (26 root + 5 /testing + 9 /vite).

import { execFileSync } from 'node:child_process'
import { chmodSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** @typedef {import('../package-api-gate.ts').PackageWitnessContext} PackageWitnessContext */
/** @typedef {import('../package-api-gate.ts').PackageWitnessDefinition} PackageWitnessDefinition */
/** @typedef {typeof import('../package-api-gate.ts').definePackageWitness} DefinePackageWitness */
/** @typedef {typeof import('../../packages/jde-jas/src/index.ts')} JdeJasModule */
/** @typedef {typeof import('../../packages/jde-classic-page/src/index.ts')} ClassicPageRootModule */
/** @typedef {typeof import('../../packages/jde-classic-page/src/testing.ts')} ClassicPageTestingModule */
/** @typedef {typeof import('../../packages/jde-classic-page/src/vite.ts')} ClassicPageViteModule */
/** @typedef {typeof import('../../packages/jde-ais/src/index.ts')} AisRootModule */
/** @typedef {typeof import('../../packages/jde-wire/src/index.ts')} JdeWireModule */
/** @typedef {import('../../packages/jde-jas/src/index.ts').EnterpriseOneHost} EnterpriseOneHost */
/** @typedef {import('../../packages/jde-jas/src/index.ts').HostWindowLike} HostWindowLike */
/** @typedef {import('../../packages/jde-jas/src/index.ts').PageHelperWindow} PageHelperWindow */
/** @typedef {import('../../packages/jde-jas/src/index.ts').CafeOneInterconnectEvent} CafeOneInterconnectEvent */
/** @typedef {import('../../packages/jde-classic-page/src/vite.ts').ClassicPageBundleAsset} ClassicPageBundleAsset */
/** @typedef {import('../../packages/jde-classic-page/src/vite.ts').ClassicPagePluginContext} ClassicPagePluginContext */

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<JdeJasModule>}
 */
async function loadJdeJas(ctx) {
  return /** @type {JdeJasModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-jas'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<ClassicPageRootModule>}
 */
async function loadClassicPageRoot(ctx) {
  return /** @type {ClassicPageRootModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-classic-page'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<ClassicPageTestingModule>}
 */
async function loadClassicPageTesting(ctx) {
  return /** @type {ClassicPageTestingModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-classic-page/testing'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<ClassicPageViteModule>}
 */
async function loadClassicPageVite(ctx) {
  return /** @type {ClassicPageViteModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-classic-page/vite'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<AisRootModule>}
 */
async function loadAisRoot(ctx) {
  return /** @type {AisRootModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-ais'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<JdeWireModule>}
 */
async function loadJdeWire(ctx) {
  return /** @type {JdeWireModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-wire'))
  )
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * @param {string} repoDir
 * @param {readonly string[]} tags
 * @returns {void}
 */
function initTaggedGitRepo(repoDir, tags) {
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Witness Bot',
    GIT_AUTHOR_EMAIL: 'witness@example.com',
    GIT_COMMITTER_NAME: 'Witness Bot',
    GIT_COMMITTER_EMAIL: 'witness@example.com',
  }
  execFileSync('git', ['init', '-q'], { cwd: repoDir, env: gitEnv })
  writeFileSync(join(repoDir, 'README.md'), 'classic-page witness\n', 'utf8')
  execFileSync('git', ['add', 'README.md'], { cwd: repoDir, env: gitEnv })
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repoDir, env: gitEnv })
  for (const tag of tags) {
    execFileSync('git', ['tag', tag], { cwd: repoDir, env: gitEnv })
  }
}

/**
 * @param {string} scriptPath
 * @param {string} body
 * @returns {string}
 */
function writeExecutableNodeScript(scriptPath, body) {
  writeFileSync(scriptPath, `#!/usr/bin/env node\n${body}\n`, 'utf8')
  chmodSync(scriptPath, 0o755)
  return scriptPath
}

/**
 * @returns {{
 *   readonly host: EnterpriseOneHost
 *   readonly hostWindow: HostWindowLike
 *   readonly pageWindow: PageHelperWindow
 *   readonly emitMessage: (event: CafeOneInterconnectEvent) => void
 * }}
 */
function createFakeJasEnvironment() {
  /** @type {Set<(event: CafeOneInterconnectEvent) => void>} */
  const listeners = new Set()

  /** @type {EnterpriseOneHost} */
  const host = {
    AISProxy: {
      callOrchestration(orchestration, input, callback) {
        callback({ jde__status: 'SUCCESS', orchestration, echoed: input })
      },
      callService(_input, service, callback) {
        if (service === '/discover.ais') {
          callback({ orchestrations: [{ name: 'ORCH_JAS', description: 'JAS', inputs: [] }] })
          return
        }
        if (service === '/capabilities.ais') {
          callback({ aisVersion: '9.2.8.0', capabilityList: [{ name: 'grid' }] })
          return
        }
        callback({ ok: true, service })
      },
    },
    getUserId: () => 'JDE_JAS',
    getUserName: () => 'JAS Operator',
    getEnvironment: () => 'JDV920',
    getRole: () => '*ALL',
    CheckForOracleSSOLoginPage: (html) => typeof html === 'string' && html.includes('Oracle SSO'),
  }

  /** @type {PageHelperWindow} */
  const pageWindow = {
    location: { origin: 'https://jas.example.com' },
    addEventListener(type, listener) {
      if (type === 'message') {
        listeners.add(listener)
      }
    },
    removeEventListener(type, listener) {
      if (type === 'message') {
        listeners.delete(listener)
      }
    },
  }

  /** @type {HostWindowLike} */
  const hostWindow = {
    ...pageWindow,
    top: host,
  }

  return {
    host,
    hostWindow,
    pageWindow,
    emitMessage(event) {
      for (const listener of Array.from(listeners)) {
        listener(event)
      }
    },
  }
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessJdeJas(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-jas-host-cafeone',
    symbols: [
      '@tamesystems/jde-jas#connectHost',
      '@tamesystems/jde-jas#findHost',
      '@tamesystems/jde-jas#parseCafeOneMessagePayload',
      '@tamesystems/jde-jas#subscribeCafeOneInterconnect',
    ],
    async positive(ctx) {
      const jas = await loadJdeJas(ctx)
      const env = createFakeJasEnvironment()

      ctx.assert.equal(jas.findHost(env.hostWindow), env.host)
      const e1 = jas.connectHost({
        hostWindow: env.hostWindow,
        pageWindow: env.pageWindow,
        timeoutMs: 2_000,
      })
      ctx.assert.equal(e1.user.userId, 'JDE_JAS')
      ctx.assert.equal(e1.user.environment, 'JDV920')

      const reply = await e1.client.invoke('ORCH_JAS', { inputs: [{ name: 'k', value: 'v' }] })
      ctx.assert.equal(isRecord(reply) && reply['orchestration'], 'ORCH_JAS')

      const discovered = await e1.client.discover?.()
      ctx.assert.equal(discovered?.[0]?.name, 'ORCH_JAS')
      const caps = await e1.client.capabilities?.()
      ctx.assert.equal(caps?.aisVersion, '9.2.8.0')

      const parsed = jas.parseCafeOneMessagePayload({
        cafeOneParams: { AN8: 4242, MCU: 'M30' },
      })
      ctx.assert.ok(parsed)
      ctx.assert.equal(Object.getPrototypeOf(parsed), null)
      ctx.assert.deepEqual({ ...parsed }, { AN8: '4242', MCU: 'M30' })

      /** @type {Array<Readonly<Record<string, string>>>} */
      const received = []
      const unsubscribe = jas.subscribeCafeOneInterconnect((params) => {
        received.push(params)
      }, env.pageWindow)
      env.emitMessage({
        origin: 'https://jas.example.com',
        data: { type: 'e1:cafeone', params: { DOCO: '1001' } },
      })
      unsubscribe()
      env.emitMessage({
        origin: 'https://jas.example.com',
        data: { type: 'e1:cafeone', params: { DOCO: '1002' } },
      })
      ctx.assert.deepEqual(
        received.map((entry) => ({ ...entry })),
        [{ DOCO: '1001' }],
      )
    },
    async negativeControl(ctx) {
      const jas = await loadJdeJas(ctx)
      const ais = await loadAisRoot(ctx)
      const wire = await loadJdeWire(ctx)

      /** @type {HostWindowLike} */
      const crossOriginWin = {}
      Object.defineProperty(crossOriginWin, 'top', {
        get() {
          throw new Error('SecurityError')
        },
      })
      ctx.assert.equal(jas.findHost({}), undefined)
      ctx.assert.equal(jas.findHost(crossOriginWin), undefined)
      ctx.assert.throws(
        () => jas.connectHost({ hostWindow: {} }),
        (err) => wire.isJdeConfigurationError(err),
      )

      /** @type {EnterpriseOneHost} */
      const faultyHost = {
        AISProxy: {
          callOrchestration(orch, _input, callback) {
            if (orch === 'EXPIRED') {
              callback({ code: 'SESSION_EXPIRED' })
              return
            }
            callback('<html>Oracle SSO Login</html>')
          },
        },
        getUserId: () => 'JDE_JAS',
        CheckForOracleSSOLoginPage: (html) =>
          typeof html === 'string' && html.includes('Oracle SSO'),
      }
      const connected = jas.connectHost(faultyHost, { timeoutMs: 2_000 })
      await ctx.assert.rejects(
        () => connected.client.invoke('EXPIRED', {}),
        (err) => ais.isAisSessionExpiredError(err),
      )
      await ctx.assert.rejects(
        () => connected.client.invoke('SSO_REDIRECT', {}),
        (err) => ais.isOutcomeUnknownError(err),
      )

      ctx.assert.equal(jas.parseCafeOneMessagePayload('not-an-object'), undefined)
      ctx.assert.equal(
        jas.parseCafeOneMessagePayload({ type: 'other', params: { A: '1' } }),
        undefined,
      )

      const env = createFakeJasEnvironment()
      /** @type {Array<Readonly<Record<string, string>>>} */
      const received = []
      const unsub = jas.subscribeCafeOneInterconnect((params) => {
        received.push(params)
      }, env.pageWindow)
      env.emitMessage({
        origin: 'https://evil.example.com',
        data: { cafeOneParams: { AN8: '9999' } },
      })
      unsub()
      ctx.assert.equal(received.length, 0)
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessClassicPageVersioning(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-classic-page-versioning',
    symbols: [
      '@tamesystems/jde-classic-page#STATUS_ARGS',
      '@tamesystems/jde-classic-page#TAG_PATTERN',
      '@tamesystems/jde-classic-page#UNKNOWN_VERSION',
      '@tamesystems/jde-classic-page#describeBuild',
      '@tamesystems/jde-classic-page#gitAt',
      '@tamesystems/jde-classic-page#gitProblem',
      '@tamesystems/jde-classic-page#isBuildVersion',
      '@tamesystems/jde-classic-page#isNodeError',
      '@tamesystems/jde-classic-page#packageName',
      '@tamesystems/jde-classic-page#releaseAt',
      '@tamesystems/jde-classic-page#releaseOf',
      '@tamesystems/jde-classic-page#resolveBuildVersion',
      '@tamesystems/jde-classic-page#retryWhileHeld',
      '@tamesystems/jde-classic-page#versionIn',
    ],
    async positive(ctx) {
      const cp = await loadClassicPageRoot(ctx)
      ctx.assert.equal(cp.TAG_PATTERN, 'v[0-9]*')
      ctx.assert.equal(cp.UNKNOWN_VERSION, '0.0.0+unknown')
      ctx.assert.equal(cp.STATUS_ARGS[0], 'status')

      const repoDir = ctx.createTempDir('cp-git-')
      initTaggedGitRepo(repoDir, ['v2.4.0'])

      const git = cp.gitAt(repoDir)
      ctx.assert.equal(cp.gitProblem(repoDir), undefined)
      ctx.assert.equal(cp.releaseOf('v2.4.0-rc.1'), '2.4.0-rc.1')
      ctx.assert.equal(cp.releaseAt(git, 'HEAD'), '2.4.0')
      ctx.assert.equal(cp.describeBuild(git), '2.4.0')
      ctx.assert.equal(cp.resolveBuildVersion(repoDir), '2.4.0')
      ctx.assert.equal(cp.isBuildVersion('2.4.0+3.abcdef1'), true)
      ctx.assert.equal(cp.packageName('2.4.0', 'demo'), 'demo-classic-page-2_4_0.zip')
      ctx.assert.equal(
        cp.versionIn('<head><meta name="demo-version" content="2.4.0"></head>', 'demo'),
        '2.4.0',
      )

      const busy = Object.assign(new Error('resource busy'), { code: 'EBUSY' })
      ctx.assert.equal(cp.isNodeError(busy, 'EBUSY'), true)
      let attempts = 0
      cp.retryWhileHeld(() => {
        attempts += 1
        if (attempts === 1) {
          throw busy
        }
      })
      ctx.assert.equal(attempts, 2)
    },
    async negativeControl(ctx) {
      const cp = await loadClassicPageRoot(ctx)
      const nonGitDir = ctx.createTempDir('cp-nogit-')
      ctx.assert.equal(typeof cp.gitProblem(nonGitDir), 'string')
      ctx.assert.equal(
        cp.describeBuild(() => undefined),
        cp.UNKNOWN_VERSION,
      )
      ctx.assert.throws(() => cp.releaseOf('not-a-tag'), /release tag/i)
      ctx.assert.throws(
        () => cp.releaseAt(() => 'v1.0.0\nv2.0.0', 'HEAD'),
        /more than one release tag/i,
      )
      ctx.assert.equal(cp.isBuildVersion('not-semver'), false)
      ctx.assert.throws(() => cp.packageName(cp.UNKNOWN_VERSION, 'demo'), /packageable/i)
      ctx.assert.throws(() => cp.packageName('1.0.0', 'INVALID_PAGE'), /valid Classic Page name/i)
      ctx.assert.equal(
        cp.versionIn('<script><meta name="demo-version" content="1.0.0"></script>', 'demo'),
        undefined,
      )
      ctx.assert.equal(cp.isNodeError(new Error('plain'), 'EBUSY'), false)

      let attempts = 0
      const missing = Object.assign(new Error('missing'), { code: 'ENOENT' })
      ctx.assert.throws(() => {
        cp.retryWhileHeld(() => {
          attempts += 1
          throw missing
        })
      }, /missing/)
      ctx.assert.equal(attempts, 1)
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessClassicPageZipAndPackaging(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-classic-page-zip-packaging',
    symbols: [
      '@tamesystems/jde-classic-page#CLASSIC_PAGE_ENTRY_FILE',
      '@tamesystems/jde-classic-page#CLASSIC_PAGE_TRUST_FILE',
      '@tamesystems/jde-classic-page#DEFAULT_ALLOWED_EXTENSIONS',
      '@tamesystems/jde-classic-page#checkProductionConfig',
      '@tamesystems/jde-classic-page#formatPackageSummary',
      '@tamesystems/jde-classic-page#injectTrustManifestScriptTag',
      '@tamesystems/jde-classic-page#packageClassicPage',
      '@tamesystems/jde-classic-page#readZipEntries',
      '@tamesystems/jde-classic-page#savePackage',
      '@tamesystems/jde-classic-page#validateClassicPageDirectory',
      '@tamesystems/jde-classic-page#validateClassicPageFiles',
      '@tamesystems/jde-classic-page#writeZip',
    ],
    async positive(ctx) {
      const cp = await loadClassicPageRoot(ctx)
      ctx.assert.equal(cp.CLASSIC_PAGE_ENTRY_FILE, 'home.html')
      ctx.assert.equal(cp.CLASSIC_PAGE_TRUST_FILE, 'trust-manifest.js')
      ctx.assert.equal(cp.DEFAULT_ALLOWED_EXTENSIONS.has('html'), true)

      const rawHtml =
        '<!doctype html><html><head><meta name="demo-version" content="1.2.0">' +
        '<script type="module" src="./app.js"></script></head><body></body></html>'
      const injected = cp.injectTrustManifestScriptTag(rawHtml)
      ctx.assert.ok(injected.indexOf('./trust-manifest.js') < injected.indexOf('./app.js'))

      const distDir = ctx.createTempDir('cp-dist-')
      const releaseDir = ctx.createTempDir('cp-rel-')
      writeFileSync(join(distDir, 'home.html'), rawHtml, 'utf8')
      writeFileSync(join(distDir, 'app.js'), 'console.log("ok")\n', 'utf8')

      ctx.assert.deepEqual(cp.validateClassicPageFiles(['home.html', 'app.js']), [])
      const dirCheck = cp.validateClassicPageDirectory(distDir)
      ctx.assert.equal(dirCheck.ok, true)

      const packaged = cp.packageClassicPage({
        page: 'demo',
        distDir,
        releaseDir,
        trustManifestScript: 'window.__TRUST__ = true;\n',
      })
      ctx.assert.equal(packaged.version, '1.2.0')
      ctx.assert.equal(packaged.saved, 'written')
      ctx.assert.equal(packaged.fileCount, 3)

      const summary = cp.formatPackageSummary(packaged, releaseDir)
      ctx.assert.equal(summary.includes('version 1.2.0'), true)

      const zipBytes = readFileSync(packaged.zipPath)
      const entries = cp.readZipEntries(zipBytes)
      ctx.assert.deepEqual(
        entries.map((entry) => entry.path),
        ['app.js', 'home.html', 'trust-manifest.js'],
      )

      const roundTrip = cp.writeZip([{ path: 'home.html', data: Buffer.from(rawHtml, 'utf8') }])
      ctx.assert.equal(cp.readZipEntries(roundTrip)[0]?.path, 'home.html')
      ctx.assert.equal(cp.savePackage(releaseDir, '1.2.0', zipBytes, 'demo'), 'unchanged')

      const appDir = ctx.createTempDir('cp-prodcheck-')
      const cleanBuild = writeExecutableNodeScript(
        join(appDir, 'build-clean.mjs'),
        [
          "import { mkdirSync, writeFileSync } from 'node:fs'",
          "import { join } from 'node:path'",
          "const idx = process.argv.indexOf('--outDir')",
          'const outDir = process.argv[idx + 1]',
          'mkdirSync(outDir, { recursive: true })',
          "writeFileSync(join(outDir, 'home.html'), '<html><body>clean</body></html>', 'utf8')",
        ].join('\n'),
      )
      cp.checkProductionConfig({
        appDir,
        buildCommand: [process.execPath, cleanBuild],
        sentinels: ['DEV_ONLY_SECRET_999'],
        env: { AIS_PASSWORD: 'DEV_ONLY_SECRET_999' },
      })
    },
    async negativeControl(ctx) {
      const cp = await loadClassicPageRoot(ctx)
      const problems = cp.validateClassicPageFiles(['app.js', '../escape.html', 'bad.exe'])
      ctx.assert.equal(problems.length >= 3, true)

      const badDist = ctx.createTempDir('cp-baddist-')
      writeFileSync(join(badDist, 'home.html'), '<html></html>', 'utf8')
      symlinkSync(join(badDist, 'home.html'), join(badDist, 'link.html'))
      ctx.assert.equal(cp.validateClassicPageDirectory(badDist).ok, false)

      ctx.assert.throws(() => cp.readZipEntries(new Uint8Array([1, 2, 3])), /zip|directory|valid/i)
      ctx.assert.throws(
        () => cp.writeZip([{ path: '../evil.js', data: new Uint8Array([1]) }]),
        /traversal/i,
      )

      const emptyDist = ctx.createTempDir('cp-emptydist-')
      const relDir = ctx.createTempDir('cp-badrel-')
      ctx.assert.throws(
        () => cp.packageClassicPage({ page: 'demo', distDir: emptyDist, releaseDir: relDir }),
        /home\.html/i,
      )

      const zipA = cp.writeZip([{ path: 'home.html', data: Buffer.from('A') }])
      const zipB = cp.writeZip([{ path: 'home.html', data: Buffer.from('B') }])
      ctx.assert.equal(cp.savePackage(relDir, '3.0.0', zipA, 'demo'), 'written')
      ctx.assert.throws(
        () => cp.savePackage(relDir, '3.0.0', zipB, 'demo'),
        /different build of 3\.0\.0/i,
      )

      const leakDir = ctx.createTempDir('cp-leak-')
      const leakBuild = writeExecutableNodeScript(
        join(leakDir, 'build-leak.mjs'),
        [
          "import { mkdirSync, writeFileSync } from 'node:fs'",
          "import { join } from 'node:path'",
          "const idx = process.argv.indexOf('--outDir')",
          'const outDir = process.argv[idx + 1]',
          'mkdirSync(outDir, { recursive: true })',
          "writeFileSync(join(outDir, 'home.html'), '<html>DEV_ONLY_SECRET_999</html>', 'utf8')",
        ].join('\n'),
      )
      ctx.assert.throws(
        () =>
          cp.checkProductionConfig({
            appDir: leakDir,
            buildCommand: [process.execPath, leakBuild],
            sentinels: ['DEV_ONLY_SECRET_999'],
            env: { AIS_PASSWORD: 'DEV_ONLY_SECRET_999' },
          }),
        /Development settings reached a production asset/i,
      )
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessClassicPageTestingSubpath(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-classic-page-testing',
    symbols: [
      '@tamesystems/jde-classic-page/testing#findChrome',
      '@tamesystems/jde-classic-page/testing#renderE1ShellHtml',
      '@tamesystems/jde-classic-page/testing#resolveStaticDistFile',
      '@tamesystems/jde-classic-page/testing#runInHeadlessE1Shell',
      '@tamesystems/jde-classic-page/testing#startInteractiveE1Shell',
    ],
    async positive(ctx) {
      const testing = await loadClassicPageTesting(ctx)
      const distDir = ctx.createTempDir('cp-shell-dist-')
      writeFileSync(join(distDir, 'home.html'), '<html><body>Classic Page</body></html>', 'utf8')

      const fakeChrome = writeExecutableNodeScript(
        join(distDir, 'fake-chrome.mjs'),
        [
          'const base = process.argv.at(-1)',
          'const extra = await fetch(new URL("/ping", base))',
          'const page = await fetch(new URL("/jde/e1pages/demo/home.html", base))',
          'await fetch(new URL("/report", base), {',
          '  method: "POST",',
          '  body: JSON.stringify({ ping: extra.status, pageStatus: page.status }),',
          '})',
        ].join('\n'),
      )
      ctx.assert.equal(testing.findChrome({ CHROME_PATH: fakeChrome }), fakeChrome)

      const html = testing.renderE1ShellHtml({
        page: 'demo',
        pagePath: '/jde/e1pages/demo/',
        userId: 'JDE_SHELL',
        environment: 'JDV920',
      })
      ctx.assert.equal(html.includes('/jde/e1pages/demo/home.html'), true)
      ctx.assert.equal(html.includes('AISProxy'), true)

      const resolved = testing.resolveStaticDistFile(distDir, 'home.html')
      ctx.assert.equal(resolved?.contentType, 'text/html')

      const shell = await testing.startInteractiveE1Shell({
        page: 'demo',
        distDir,
        port: 0,
      })
      try {
        const rootRes = await fetch(shell.url)
        ctx.assert.equal(rootRes.status, 200)
        const pageRes = await fetch(new URL(`${shell.pagePath}home.html`, shell.url))
        ctx.assert.equal(pageRes.status, 200)
      } finally {
        await shell.close()
      }

      /** @type {Record<string, unknown> | undefined} */
      let receivedReport = undefined
      const isWin32 = process.platform === 'win32'
      const headlessChrome = isWin32 ? testing.findChrome() : fakeChrome
      ctx.assert.ok(headlessChrome, 'expected a runnable headless browser binary for win32 witness')
      const headlessShellHtml = isWin32
        ? '<!doctype html><html><body><script>' +
          'Promise.all([fetch("/ping"), fetch("/jde/e1pages/demo/home.html")]).then(([extra, page]) => ' +
          'fetch("/report", { method: "POST", body: JSON.stringify({ ping: extra.status, pageStatus: page.status }) })' +
          ');</script></body></html>'
        : html
      await testing.runInHeadlessE1Shell({
        chromePath: headlessChrome,
        distDir,
        pagePath: '/jde/e1pages/demo/',
        shellHtml: headlessShellHtml,
        timeoutMs: isWin32 ? 15_000 : 5_000,
        extraRoute(path, _req, res) {
          if (path === '/ping') {
            res.writeHead(200, { 'content-type': 'text/plain' }).end('pong')
            return true
          }
          return false
        },
        async onReport(report) {
          receivedReport = report
        },
      })
      ctx.assert.deepEqual(receivedReport, { ping: 200, pageStatus: 200 })
    },
    async negativeControl(ctx) {
      const testing = await loadClassicPageTesting(ctx)
      const distDir = ctx.createTempDir('cp-shell-neg-')
      const missingChrome = join(distDir, 'does-not-exist-chrome')
      ctx.assert.notEqual(testing.findChrome({ CHROME_PATH: missingChrome }), missingChrome)

      ctx.assert.equal(testing.resolveStaticDistFile(distDir, '../outside.txt'), undefined)
      ctx.assert.equal(testing.resolveStaticDistFile(distDir, 'missing.html'), undefined)

      const shell = await testing.startInteractiveE1Shell({
        page: 'demo',
        distDir,
        port: 0,
      })
      try {
        const notFound = await fetch(new URL('/does-not-exist', shell.url))
        ctx.assert.equal(notFound.status, 404)
      } finally {
        await shell.close()
      }

      const isWin32 = process.platform === 'win32'
      const crashingChrome = isWin32
        ? process.execPath
        : writeExecutableNodeScript(join(distDir, 'crash-chrome.mjs'), 'process.exit(17)')
      await ctx.assert.rejects(
        () =>
          testing.runInHeadlessE1Shell({
            chromePath: crashingChrome,
            distDir,
            pagePath: '/jde/e1pages/demo/',
            shellHtml: '<html></html>',
            timeoutMs: 3_000,
            async onReport() {
              throw new Error('should not be called')
            },
          }),
        isWin32 ? /exited before reporting \(9\)/ : /17/,
      )
    },
  })
}

/**
 * @param {PackageWitnessContext} ctx
 * @param {ClassicPageViteModule} vite
 * @returns {void}
 */
function assertVitePluginsPositive(ctx, vite) {
  const repoDir = ctx.createTempDir('cp-vite-git-')
  initTaggedGitRepo(repoDir, ['v1.5.0'])
  ctx.assert.equal(vite.buildVersion('build', repoDir), '1.5.0')

  const metaPlugin = vite.versionMeta('demo', '1.5.0')
  const tags = metaPlugin.transformIndexHtml ? metaPlugin.transformIndexHtml() : []
  ctx.assert.equal(tags[0]?.attrs?.['content'], '1.5.0')

  const entryPlugin = vite.classicPageEntry()
  /** @type {Record<string, ClassicPageBundleAsset>} */
  const bundle = { 'index.html': { type: 'asset', source: '<html></html>' } }
  /** @type {Array<{ readonly fileName: string; readonly source: string | Uint8Array }>} */
  const emitted = []
  /** @type {ClassicPagePluginContext} */
  const pluginCtx = {
    emitFile(file) {
      emitted.push(file)
      return file.fileName
    },
    error(msg) {
      throw new Error(msg)
    },
  }
  ctx.assert.ok(entryPlugin.generateBundle)
  entryPlugin.generateBundle.call(pluginCtx, {}, bundle)
  ctx.assert.equal(emitted[0]?.fileName, 'home.html')
  ctx.assert.equal('index.html' in bundle, false)

  const plugins = vite.classicPagePlugin({ page: 'demo', version: '1.5.0' })
  ctx.assert.equal(plugins.length, 2)
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessClassicPageViteSubpath(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-classic-page-vite',
    symbols: [
      '@tamesystems/jde-classic-page/vite#aisProxy',
      '@tamesystems/jde-classic-page/vite#buildVersion',
      '@tamesystems/jde-classic-page/vite#classicPageEntry',
      '@tamesystems/jde-classic-page/vite#classicPagePlugin',
      '@tamesystems/jde-classic-page/vite#createAisProxyConfig',
      '@tamesystems/jde-classic-page/vite#loadDotEnvFiles',
      '@tamesystems/jde-classic-page/vite#parseDevProxy',
      '@tamesystems/jde-classic-page/vite#parseProxyPath',
      '@tamesystems/jde-classic-page/vite#versionMeta',
    ],
    async positive(ctx) {
      const vite = await loadClassicPageVite(ctx)
      const envDir = ctx.createTempDir('cp-vite-env-')
      writeFileSync(
        join(envDir, '.env'),
        'VITE_AIS_PROXY_PATH=/ais\nAIS_URL=https://ais.example.com\n',
        'utf8',
      )
      writeFileSync(join(envDir, '.env.local'), 'AIS_USERNAME=JDE\nAIS_PASSWORD=secret\n', 'utf8')

      const loaded = vite.loadDotEnvFiles('development', [envDir], {})
      ctx.assert.equal(vite.parseProxyPath(loaded), '/ais')
      const parsed = vite.parseDevProxy(loaded)
      ctx.assert.equal(parsed?.auth, 'JDE:secret')

      const proxyCfg = vite.createAisProxyConfig(loaded)
      const proxyRule = proxyCfg['^/ais(?:[/?]|$)']
      ctx.assert.ok(proxyRule)
      ctx.assert.equal(proxyRule.target, 'https://ais.example.com')
      ctx.assert.ok(proxyRule.rewrite)
      ctx.assert.equal(proxyRule.rewrite('/ais/ORCH_1'), '/jderest/orchestrator/ORCH_1')
      ctx.assert.equal(
        proxyRule.rewrite('/ais/__jderest/v2/dataservice'),
        '/jderest/v2/dataservice',
      )

      const fromDisk = vite.aisProxy('development', [envDir])
      ctx.assert.equal(fromDisk['^/ais(?:[/?]|$)']?.target, 'https://ais.example.com')
      assertVitePluginsPositive(ctx, vite)
    },
    async negativeControl(ctx) {
      const vite = await loadClassicPageVite(ctx)
      const cp = await loadClassicPageRoot(ctx)
      ctx.assert.throws(() => vite.parseProxyPath({ VITE_AIS_PROXY_PATH: '/ais/' }), /trailing/i)
      ctx.assert.throws(() => vite.parseDevProxy({ VITE_AIS_PROXY_PATH: '/ais' }), /AIS_URL/i)
      ctx.assert.throws(
        () =>
          vite.createAisProxyConfig({}, () => {
            throw new Error('env-rejected')
          }),
        /env-rejected/,
      )

      const ambiguousRepo = ctx.createTempDir('cp-vite-badgit-')
      initTaggedGitRepo(ambiguousRepo, ['v1.0.0', 'v2.0.0'])
      ctx.assert.throws(
        () => vite.buildVersion('build', ambiguousRepo),
        /more than one release tag/i,
      )
      ctx.assert.equal(vite.buildVersion('serve', ambiguousRepo, 'witness'), cp.UNKNOWN_VERSION)

      ctx.assert.throws(() => vite.versionMeta('BAD_PAGE', '1.0.0'), /valid Classic Page name/i)
      ctx.assert.throws(() => vite.versionMeta('demo', 'bad-version'), /valid SemVer/i)
      ctx.assert.throws(
        () => vite.classicPagePlugin({ version: '1.0.0' }),
        /requires options\.page/i,
      )

      const entryPlugin = vite.classicPageEntry()
      /** @type {ClassicPagePluginContext} */
      const pluginCtx = {
        emitFile() {
          return ''
        },
        error(msg) {
          throw new Error(msg)
        },
      }
      ctx.assert.throws(
        () => entryPlugin.generateBundle?.call(pluginCtx, {}, {}),
        /produced no index\.html/i,
      )
    },
  })
}

/**
 * @param {{ readonly definePackageWitness: DefinePackageWitness }} helpers
 * @returns {readonly PackageWitnessDefinition[]}
 */
export default function createJasClassicWitnesses({ definePackageWitness }) {
  return [
    witnessJdeJas(definePackageWitness),
    witnessClassicPageVersioning(definePackageWitness),
    witnessClassicPageZipAndPackaging(definePackageWitness),
    witnessClassicPageTestingSubpath(definePackageWitness),
    witnessClassicPageViteSubpath(definePackageWitness),
  ]
}
