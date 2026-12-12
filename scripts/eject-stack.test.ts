import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import { HELD_ORDERS_STACK, type StackSpec } from '../packages/rondo-stacks/src/core.ts'
import { bakeAndroidStackProject, HANDHELD_TRANSFER_SAMPLE } from './android-generators.ts'
import { parseBakeArgs } from './bake-stack.ts'
import { ejectStack, parseEjectArgs } from './eject-stack.ts'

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
