import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'
import { parse as parseYaml } from 'yaml'

import { HELD_ORDERS_STACK, type StackSpec } from '../packages/rondo-stacks/src/core.ts'
import { bakeAndroidStackProject, HANDHELD_TRANSFER_SAMPLE } from './android-generators.ts'
import { parseBakeArgs } from './bake-stack.ts'
import {
  ejectStack,
  parseEjectArgs,
  validateClassicPageWorkspaceDependencies,
} from './eject-stack.ts'

const REPO_ROOT = resolve(import.meta.dirname, '..')

const EJECTED_CLASSIC_PAGE_TS_FILES = (slug: string): readonly string[] => [
  'app/main.tsx',
  `app/${slug}/App.tsx`,
  `app/${slug}/App.test.tsx`,
  `app/${slug}/StackBehavior.test.tsx`,
  `app/${slug}/spec.ts`,
  `app/${slug}/spec-integrity.ts`,
  `app/${slug}/config.ts`,
  `app/${slug}/app-config.ts`,
  'app/env.d.ts',
  'app/test-dom.ts',
  'app/verify-spec.ts',
  'vite.config.ts',
]

function findWorkspacePackageDirs(repoRoot: string): Map<string, string> {
  const packagesDir = join(repoRoot, 'packages')
  const map = new Map<string, string>()
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue
    }
    const pkgDir = join(packagesDir, entry.name)
    const pkgJsonPath = join(pkgDir, 'package.json')
    if (!existsSync(pkgJsonPath)) {
      continue
    }
    const manifest = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as { name?: string }
    if (typeof manifest.name === 'string') {
      map.set(manifest.name, pkgDir)
    }
  }
  return map
}

function linkDeclaredDependencies(appDir: string, repoRoot: string): void {
  const manifest = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  const declared: Record<string, string> = {
    ...manifest.dependencies,
    ...manifest.devDependencies,
  }
  const workspacePackages = findWorkspacePackageDirs(repoRoot)
  const appNodeModules = join(appDir, 'node_modules')
  mkdirSync(appNodeModules, { recursive: true })

  for (const [depName, spec] of Object.entries(declared)) {
    const linkPath = join(appNodeModules, depName)
    mkdirSync(dirname(linkPath), { recursive: true })
    if (spec.startsWith('workspace:')) {
      const target = workspacePackages.get(depName)
      if (target === undefined) {
        throw new Error(
          `Workspace package "${depName}" not found under ${join(repoRoot, 'packages')}`,
        )
      }
      symlinkSync(target, linkPath, 'dir')
    } else {
      const target = join(repoRoot, 'node_modules', depName)
      if (!existsSync(target)) {
        throw new Error(
          `Catalog/registry dependency "${depName}" not found under ${join(repoRoot, 'node_modules')}`,
        )
      }
      symlinkSync(target, linkPath, 'dir')
    }
  }

  // Provide @types/node from the workspace virtual store for vite.config.ts (node:path, import.meta.dirname).
  const typesNodeTarget = join(repoRoot, 'node_modules', '.pnpm', 'node_modules', '@types', 'node')
  if (existsSync(typesNodeTarget)) {
    const typesDir = join(appNodeModules, '@types')
    mkdirSync(typesDir, { recursive: true })
    symlinkSync(typesNodeTarget, join(typesDir, 'node'), 'dir')
  }
}

function runTscOnEjectedApp(
  appDir: string,
  files: readonly string[],
): { readonly status: number | null; readonly output: string } {
  const rootTsconfig = JSON.parse(readFileSync(join(REPO_ROOT, 'tsconfig.json'), 'utf8')) as {
    compilerOptions: Record<string, unknown>
  }
  const tsconfigPath = join(appDir, 'tsconfig.typecheck.json')
  writeFileSync(
    tsconfigPath,
    `${JSON.stringify(
      {
        compilerOptions: {
          ...rootTsconfig.compilerOptions,
          noEmit: true,
        },
        files,
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  const tscScript = resolve(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
  const run = spawnSync(process.execPath, [tscScript, '--noEmit', '-p', tsconfigPath], {
    cwd: appDir,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  })
  const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`.trim()
  return { status: run.status, output }
}

describe('Level 5 stack:eject & Mode B stack:bake generators (E1 + Android)', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('validates E1 and Android CLI arguments for eject and bake', () => {
    expect(parseEjectArgs(['held-orders', 'order-holds'])).toEqual({
      source: 'held-orders',
      slug: 'order-holds',
    })
    expect(
      parseEjectArgs([
        'handheld-transfer',
        'wh-transfer',
        '--target=android',
        '--package=org.acme.transfer',
        '--scanner=zebra-datawedge',
      ]),
    ).toEqual({
      source: 'handheld-transfer',
      slug: 'wh-transfer',
      target: 'android',
      androidPackage: 'org.acme.transfer',
      scannerPreset: 'zebra-datawedge',
    })
    expect(typeof parseEjectArgs(['held-orders'])).toBe('string')
    expect(typeof parseEjectArgs(['held-orders', 'BadSlug'])).toBe('string')
    expect(typeof parseEjectArgs(['held-orders', 'ok-slug', '--target=windows'])).toBe('string')

    expect(
      parseBakeArgs([
        'handheld-transfer',
        '--target=android',
        '--package=org.acme.baked',
        '--ais-url=https://ais.example.com',
        '--scanner=honeywell-intent',
      ]),
    ).toEqual({
      source: 'handheld-transfer',
      target: 'android',
      androidPackage: 'org.acme.baked',
      aisUrl: 'https://ais.example.com',
      scannerPreset: 'honeywell-intent',
    })
    expect(typeof parseBakeArgs([])).toBe('string')
    expect(typeof parseBakeArgs(['handheld-transfer', '--scanner=laser'])).toBe('string')
  })

  it('ejects a validated Stack into a standalone Classic Page app wired to workspace packages', () => {
    const root = mkdtempSync(join(tmpdir(), 'e1-eject-'))
    dirs.push(root)
    const written = ejectStack({ root, slug: 'order-holds', spec: HELD_ORDERS_STACK })
    expect(written).toContain('apps/order-holds/package.json')
    expect(written).toContain('apps/order-holds/app/order-holds/spec.ts')
    expect(existsSync(join(root, 'apps/order-holds/app/order-holds/App.tsx'))).toBe(true)

    const manifest = JSON.parse(
      readFileSync(join(root, 'apps/order-holds/package.json'), 'utf8'),
    ) as { name: string; dependencies: Record<string, string> }
    expect(manifest.name).toBe('@tamesystems/rondo-order-holds')
    expect(manifest.dependencies['@tamesystems/rondo-stacks']).toBe('workspace:*')

    expect(() => ejectStack({ root, slug: 'order-holds', spec: HELD_ORDERS_STACK })).toThrow(
      /already exists/,
    )
  })

  it('typechecks all generated Classic Page TypeScript files with strict tsc against real workspace packages and catches missing effectMode', () => {
    const root = mkdtempSync(join(tmpdir(), 'e1-eject-tsc-'))
    dirs.push(root)
    ejectStack({ root, slug: 'order-holds', spec: HELD_ORDERS_STACK })
    const appDir = join(root, 'apps', 'order-holds')
    linkDeclaredDependencies(appDir, REPO_ROOT)

    const files = EJECTED_CLASSIC_PAGE_TS_FILES('order-holds')
    const positive = runTscOnEjectedApp(appDir, files)
    expect(positive.output).toBe('')
    expect(positive.status).toBe(0)

    // Negative self-check: stripping effectMode from StackRenderer must fail tsc with a concrete diagnostic
    const appTsxPath = join(appDir, 'app', 'order-holds', 'App.tsx')
    const appSource = readFileSync(appTsxPath, 'utf8')
    const stripped = appSource.replace(/\s+effectMode="live"/, '')
    expect(stripped).not.toBe(appSource)
    writeFileSync(appTsxPath, stripped, 'utf8')

    const negative = runTscOnEjectedApp(appDir, files)
    expect(negative.status).not.toBe(0)
    expect(negative.output).toContain('effectMode')
  })

  it('runs the generated CI verification and rejects a changed spec and a changed signature', () => {
    const root = mkdtempSync(join(tmpdir(), 'e1-eject-verify-'))
    dirs.push(root)
    const slug = 'order-holds'
    ejectStack({ root, slug, spec: HELD_ORDERS_STACK })
    const appDir = join(root, 'apps', slug)
    linkDeclaredDependencies(appDir, REPO_ROOT)
    symlinkSync(join(REPO_ROOT, 'packages'), join(root, 'packages'), 'dir')
    symlinkSync(
      join(REPO_ROOT, 'node_modules', '.bin'),
      join(appDir, 'node_modules', '.bin'),
      'dir',
    )

    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !key.startsWith('VITE_') && !key.startsWith('AIS_'),
      ),
    )
    const npm = (...args: string[]) => {
      const run = spawnSync('npm', args, {
        cwd: appDir,
        env: cleanEnv,
        encoding: 'utf8',
        shell: process.platform === 'win32',
        timeout: 90_000,
      })
      return { status: run.status, output: `${run.stdout}\n${run.stderr}` }
    }
    const verify = () => npm('run', 'verify')
    const clean = verify()
    expect(clean.status, clean.output).toBe(0)
    for (const card of HELD_ORDERS_STACK.cards) {
      expect(clean.output).toContain(`opens card ${card.id}`)
    }
    for (const [key, binding] of Object.entries(HELD_ORDERS_STACK.orchestrations)) {
      if (binding.mode === 'mutation') {
        expect(clean.output).toContain(`compiles mutation intent ${key}`)
      }
    }
    const workflow = parseYaml(
      readFileSync(join(appDir, '.github/workflows/rondo-ejected-verify.yml'), 'utf8'),
    ) as { jobs: { verify: { steps: readonly { run?: string }[] } } }
    expect(workflow.jobs.verify.steps.some((step) => step.run?.includes('npm run verify'))).toBe(
      true,
    )

    const specPath = join(appDir, 'app', slug, 'spec.ts')
    const original = readFileSync(specPath, 'utf8')
    writeFileSync(specPath, original.replace(HELD_ORDERS_STACK.meta.title, 'Altered title'))
    const tampered = verify()
    expect(tampered.status).not.toBe(0)
    expect(tampered.output).toMatch(/signature/i)

    writeFileSync(specPath, original.replace('DEMO_ORCH_RELEASE_HOLD', 'CHANGED_WRITE_TARGET'))
    const changedIntent = npm(
      'exec',
      '--offline',
      '--',
      'vp',
      'test',
      'run',
      'StackBehavior.test.tsx',
    )
    expect(changedIntent.status, changedIntent.output).toBe(1)
    expect(changedIntent.output).toContain('compiles mutation intent releaseHold')
    expect(changedIntent.output).toContain('CHANGED_WRITE_TARGET')

    writeFileSync(specPath, original.replace('"initialCard": "search"', '"initialCard": "missing"'))
    const invalid = verify()
    expect(invalid.status).not.toBe(0)
    expect(invalid.output).toContain('Stack publish preflight failed')

    writeFileSync(specPath, original)
    const integrityPath = join(appDir, 'app', slug, 'spec-integrity.ts')
    const integrity = readFileSync(integrityPath, 'utf8')
    const changed = integrity.replace(
      /("signature": ")[0-9a-f]/,
      (_, prefix: string) => `${prefix}g`,
    )
    expect(changed).not.toBe(integrity)
    writeFileSync(integrityPath, changed)
    const unverified = verify()
    expect(unverified.status).not.toBe(0)
    expect(unverified.output).toMatch(/signature/i)
  }, 110_000)

  it('emits explicit effectMode="live" on StackRenderer without fallback defaults and documents monorepo workspace dependencies honestly', () => {
    const root = mkdtempSync(join(tmpdir(), 'e1-eject-docs-'))
    dirs.push(root)
    const written = ejectStack({ root, slug: 'order-holds', spec: HELD_ORDERS_STACK })
    const appDir = join(root, 'apps', 'order-holds')

    const appSource = readFileSync(join(appDir, 'app', 'order-holds', 'App.tsx'), 'utf8')
    expect(appSource).toMatch(/<StackRenderer[^>]*\beffectMode="live"/)
    expect(appSource).not.toMatch(/\?\?\s*['"]live['"]/)
    expect(appSource).not.toMatch(/\|\|\s*['"]live['"]/)

    expect(written).toContain('apps/order-holds/README.md')
    const readme = readFileSync(join(appDir, 'README.md'), 'utf8')
    expect(readme).toContain('workspace:*')
    expect(readme).toContain('catalog:')
    expect(readme).toMatch(/monorepo/i)
    expect(readme).toContain('pnpm-workspace.yaml')

    // Outside the monorepo workspace, validation reports missing workspace:* and catalog: resolution.
    const isolated = validateClassicPageWorkspaceDependencies(root, 'order-holds')
    expect(isolated.ok).toBe(false)
    expect(isolated.missingWorkspacePackages).toEqual(
      expect.arrayContaining([
        '@tamesystems/rondo-host',
        '@tamesystems/rondo-stacks',
        '@tamesystems/rondo-ui',
        '@tamesystems/rondo-packager',
      ]),
    )
    expect(isolated.missingCatalogEntries).toEqual(expect.arrayContaining(['remix', 'vite-plus']))
    expect(isolated.errors.join(' ')).toMatch(/pnpm-workspace\.yaml/i)

    // Inside a workspace backed by the real repo's pnpm-workspace.yaml and packages/, validation passes.
    symlinkSync(join(REPO_ROOT, 'pnpm-workspace.yaml'), join(root, 'pnpm-workspace.yaml'), 'file')
    symlinkSync(join(REPO_ROOT, 'packages'), join(root, 'packages'), 'dir')
    const inWorkspace = validateClassicPageWorkspaceDependencies(root, 'order-holds')
    expect(inWorkspace.ok).toBe(true)
    expect(inWorkspace.missingWorkspacePackages).toEqual([])
    expect(inWorkspace.missingCatalogEntries).toEqual([])
    expect(inWorkspace.errors).toEqual([])
  })

  it('reports specific missing workspace packages and catalog entries when pnpm-workspace.yaml is incomplete', () => {
    const root = mkdtempSync(join(tmpdir(), 'e1-eject-ws-'))
    dirs.push(root)
    ejectStack({ root, slug: 'order-holds', spec: HELD_ORDERS_STACK })
    writeFileSync(
      join(root, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\ncatalog:\n  remix: 3.4.0\n',
      'utf8',
    )
    const result = validateClassicPageWorkspaceDependencies(root, 'order-holds')
    expect(result.ok).toBe(false)
    expect(result.missingCatalogEntries).toEqual(['happy-dom', 'vite-plus'])
    expect(result.missingWorkspacePackages).toContain('@tamesystems/rondo-stacks')
    expect(result.errors.join('\n')).toContain('apps/*')
    expect(result.errors.join('\n')).toContain('vite-plus')
  })

  it('refuses to eject a Stack that fails safety preflight checks', () => {
    const root = mkdtempSync(join(tmpdir(), 'e1-eject-bad-'))
    dirs.push(root)
    const unsafe: StackSpec = {
      ...HELD_ORDERS_STACK,
      cards: [
        {
          ...HELD_ORDERS_STACK.cards[0]!,
          onEnter: [{ type: 'callOrchestration', binding: 'releaseHold', inputs: {} }],
        },
        HELD_ORDERS_STACK.cards[1]!,
      ],
    }
    expect(() => ejectStack({ root, slug: 'unsafe-app', spec: unsafe })).toThrow(/preflight failed/)
  })

  it('bakes a Mode B standalone Android Expo/Gradle project stamped with stack.json, HTTPS guard, and backup exclusions', () => {
    const root = mkdtempSync(join(tmpdir(), 'e1-bake-android-'))
    dirs.push(root)
    const outDir = join(root, 'warehouse-transfer-android')
    const baked = bakeAndroidStackProject({
      spec: HANDHELD_TRANSFER_SAMPLE,
      outputDir: outDir,
      version: '1.2.0',
      androidPackage: 'org.acme.transfer',
      defaultAisUrl: 'https://ais.acme.example',
      scannerPreset: 'zebra-datawedge',
    })

    expect(baked.androidPackage).toBe('org.acme.transfer')
    expect(baked.files).toContain('stack.json')
    expect(baked.files).toContain('app.config.ts')
    expect(baked.files).toContain('eas.json')
    expect(baked.files).toContain('src/App.tsx')

    const appJson = JSON.parse(readFileSync(join(outDir, 'app.json'), 'utf8')) as {
      expo: { name: string; android: { package: string } }
    }
    expect(appJson.expo.name).toBe('Warehouse Inventory Transfer')
    expect(appJson.expo.android.package).toBe('org.acme.transfer')

    const stampedSpec = JSON.parse(readFileSync(join(outDir, 'stack.json'), 'utf8')) as StackSpec
    expect(stampedSpec.meta.targets).toContain('android')

    const appConfig = readFileSync(join(outDir, 'app.config.ts'), 'utf8')
    expect(appConfig).toContain('usesCleartextTraffic')
    expect(appConfig).toContain('https://ais.acme.example')
    expect(appConfig).toContain('zebra-datawedge')

    // Rejects cleartext HTTP AIS URLs and invalid Android package names
    expect(() =>
      bakeAndroidStackProject({
        spec: HANDHELD_TRANSFER_SAMPLE,
        outputDir: join(root, 'bad-http'),
        version: '1.0.0',
        defaultAisUrl: 'http://insecure.example.com',
      }),
    ).toThrow(/HTTPS/i)

    expect(() =>
      bakeAndroidStackProject({
        spec: HANDHELD_TRANSFER_SAMPLE,
        outputDir: join(root, 'bad-pkg'),
        version: '1.0.0',
        androidPackage: 'Bad.Package!',
      }),
    ).toThrow(/Invalid Android package/)
  })

  it('ejects a validated Stack into a standalone Expo/RN TypeScript app under apps/<slug> and blocks E1-only openE1App specs', () => {
    const root = mkdtempSync(join(tmpdir(), 'e1-eject-android-'))
    dirs.push(root)
    const written = ejectStack({
      root,
      slug: 'warehouse-transfer',
      spec: HANDHELD_TRANSFER_SAMPLE,
      target: 'android',
      androidPackage: 'org.acme.warehouse',
      scannerPreset: 'honeywell-intent',
    })

    expect(written).toContain('apps/warehouse-transfer/package.json')
    expect(written).toContain('apps/warehouse-transfer/src/spec.ts')
    expect(written).toContain('apps/warehouse-transfer/src/App.tsx')
    expect(written).toContain('apps/warehouse-transfer/src/App.test.tsx')
    expect(written).toContain('apps/warehouse-transfer/src/storage.ts')

    const manifest = JSON.parse(
      readFileSync(join(root, 'apps/warehouse-transfer/package.json'), 'utf8'),
    ) as { name: string; dependencies: Record<string, string> }
    expect(manifest.name).toBe('@tamesystems/rondo-warehouse-transfer')
    expect(manifest.dependencies['@tamesystems/rondo-ui-native']).toBe('workspace:*')
    expect(manifest.dependencies['expo-sqlite']).toBe('catalog:')

    // Blocks Android eject if the spec uses E1 JAS-only openE1App
    const e1OnlyShellSpec: StackSpec = {
      ...HANDHELD_TRANSFER_SAMPLE,
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'actions',
              id: 'act-1',
              buttons: [
                {
                  id: 'open-jde',
                  label: 'Open P4113',
                  actions: [{ type: 'openE1App', appId: 'P4113', formId: 'W4113A' }],
                },
              ],
            },
          ],
        },
      ],
    }
    expect(() =>
      ejectStack({ root, slug: 'bad-android', spec: e1OnlyShellSpec, target: 'android' }),
    ).toThrow(/Android preflight failed/)
  })

  it('supports --target=ios in CLI parsing and emits iOS bundleIdentifier, ATS HTTPS, and EAS IPA profiles', () => {
    const parsedBake = parseBakeArgs([
      'handheld-transfer',
      '--target=ios',
      '--package=org.acme.ios',
    ])
    expect(typeof parsedBake).toBe('object')
    if (typeof parsedBake === 'object') {
      expect(parsedBake.target).toBe('ios')
      expect(parsedBake.androidPackage).toBe('org.acme.ios')
    }
    const parsedEject = parseEjectArgs(['handheld-transfer', 'ios-supervisor', '--target=ios'])
    expect(typeof parsedEject).toBe('object')
    if (typeof parsedEject === 'object') {
      expect(parsedEject.target).toBe('ios')
    }

    const root = mkdtempSync(join(tmpdir(), 'e1-ios-eject-'))
    dirs.push(root)
    const files = ejectStack({
      root,
      slug: 'ios-supervisor',
      spec: HANDHELD_TRANSFER_SAMPLE,
      target: 'ios',
      androidPackage: 'org.acme.ios_supervisor',
    })
    expect(files).toContain('apps/ios-supervisor/app.json')
    expect(files).toContain('apps/ios-supervisor/eas.json')
    const appJson = JSON.parse(readFileSync(join(root, 'apps/ios-supervisor/app.json'), 'utf8'))
    expect(appJson.expo.ios.bundleIdentifier).toBe('org.acme.ios_supervisor')
    expect(appJson.expo.ios.supportsTablet).toBe(true)
    expect(appJson.expo.ios.infoPlist.NSAppTransportSecurity.NSAllowsArbitraryLoads).toBe(false)
    const easJson = JSON.parse(readFileSync(join(root, 'apps/ios-supervisor/eas.json'), 'utf8'))
    expect(easJson.build.preview.ios.enterpriseProvisioning).toBe('adhoc')
  })
})
