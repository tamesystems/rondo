import { createBrowserZip, type BrowserZipEntry } from './browser-zip.ts'

// Pure, isomorphic Android / Expo project generator shared by Studio browser exports
// and CLI workflows (`@tamesystems/rondo-packager/android`), mirroring `@tamesystems/rondo-packager/ignition`.

export type PackagedAndroidScannerPreset =
  | 'keyboard-wedge'
  | 'zebra-datawedge'
  | 'honeywell-intent'
  | 'camera'

export interface AndroidProjectSpecLike {
  readonly version: 1
  readonly meta: {
    readonly id: string
    readonly title: string
    readonly targets?: readonly string[] | undefined
  }
}

export interface AndroidProjectOptions {
  readonly spec: AndroidProjectSpecLike
  readonly version: string
  readonly androidPackage: string
  readonly normalizedAisUrl: string
  readonly scannerPreset: PackagedAndroidScannerPreset
}

export interface PackagedAndroidZipResult {
  readonly filename: string
  readonly bytes: Uint8Array
  readonly files: readonly string[]
}

export const ANDROID_PACKAGE_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/

export function normalizeAndroidProjectSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
  return cleaned !== '' && /^[a-z]/.test(cleaned) ? cleaned : `e1-${cleaned || 'app'}`
}

export function defaultAndroidPackageForStack(spec: AndroidProjectSpecLike): string {
  const segment = normalizeAndroidProjectSlug(spec.meta.id).replaceAll('-', '_')
  return `org.e1pages.${segment}`
}

export function buildAndroidExportCommands(options: {
  readonly specId: string
  readonly androidPackage: string
  readonly defaultAisUrl: string
  readonly scannerPreset: PackagedAndroidScannerPreset
}): { readonly bakeCommand: string; readonly ejectCommand: string } {
  const slug = normalizeAndroidProjectSlug(options.specId)
  const fileArg = `${options.specId}.stack.json`
  const pkgFlag = options.androidPackage.trim() ? ` --package=${options.androidPackage.trim()}` : ''
  const urlFlag = options.defaultAisUrl.trim() ? ` --ais-url=${options.defaultAisUrl.trim()}` : ''
  const scanFlag =
    options.scannerPreset !== 'keyboard-wedge' ? ` --scanner=${options.scannerPreset}` : ''
  const flags = `--target=android${pkgFlag}${urlFlag}${scanFlag}`
  return {
    bakeCommand: `pnpm stack:bake ${fileArg} ${flags}`,
    ejectCommand: `pnpm stack:eject ${fileArg} ${slug} ${flags}`,
  }
}

function generatedImport(clause: string, specifier: string): string {
  return `${'imp'}ort ${clause} ${'fr'}om '${specifier}'`
}

export function buildAndroidProjectFiles(
  options: AndroidProjectOptions,
): Readonly<Record<string, string>> {
  const slug = normalizeAndroidProjectSlug(options.spec.meta.id)
  const existingTargets = options.spec.meta.targets ?? ['e1']
  const androidSpec = {
    ...options.spec,
    meta: {
      ...options.spec.meta,
      targets: existingTargets.includes('android')
        ? existingTargets
        : [...existingTargets, 'android'],
    },
  }
  const pkg = options.androidPackage.trim()
  const scheme = slug.replaceAll(/[^a-z0-9]/g, '') || 'e1app'
  const cleanVer = options.version.replace(/^v/, '').replace(/[^0-9A-Za-z.-]/g, '') || '1.0.0'
  return {
    'package.json': `${JSON.stringify(
      {
        name: `@tamesystems/rondo-${slug}`,
        version: cleanVer,
        private: true,
        type: 'module',
        main: 'index.ts',
        scripts: {
          android: 'expo run:android',
          dev: 'expo start',
          prebuild: 'expo prebuild',
          typecheck: 'tsc --noEmit',
        },
        dependencies: {
          '@tamesystems/rondo-host': 'workspace:*',
          '@tamesystems/rondo-stacks': 'workspace:*',
          '@tamesystems/rondo-ui': 'workspace:*',
          '@tamesystems/rondo-ui-native': 'workspace:*',
          expo: 'catalog:',
          'expo-audio': 'catalog:',
          'expo-constants': 'catalog:',
          'expo-crypto': 'catalog:',
          'expo-file-system': 'catalog:',
          'expo-haptics': 'catalog:',
          'expo-linking': 'catalog:',
          'expo-secure-store': 'catalog:',
          'expo-sharing': 'catalog:',
          'expo-sqlite': 'catalog:',
          'expo-web-browser': 'catalog:',
          react: 'catalog:',
          'react-native': 'catalog:',
          'react-native-safe-area-context': 'catalog:',
        },
      },
      null,
      2,
    )}\n`,
    'app.json': `${JSON.stringify(
      {
        expo: {
          name: androidSpec.meta.title,
          slug,
          version: '1.0.0',
          scheme,
          orientation: 'portrait',
          userInterfaceStyle: 'automatic',
          plugins: [
            'expo-sqlite',
            'expo-web-browser',
            [
              'expo-audio',
              {
                microphonePermission: false,
                recordAudioAndroid: false,
                enableBackgroundRecording: false,
                enableBackgroundPlayback: false,
              },
            ],
            ['expo-secure-store', { configureAndroidBackup: false }],
          ],
          android: { package: pkg, predictiveBackGestureEnabled: true },
          extra: {
            defaultAisBaseUrl: options.normalizedAisUrl,
            scannerPreset: options.scannerPreset,
          },
        },
      },
      null,
      2,
    )}\n`,
    'eas.json': `${JSON.stringify(
      {
        cli: { version: '>= 16.0.0', appVersionSource: 'local' },
        build: {
          preview: { distribution: 'internal', android: { buildType: 'apk' } },
          production: { android: { buildType: 'app-bundle' } },
        },
      },
      null,
      2,
    )}\n`,
    'stack.json': `${JSON.stringify(androidSpec, null, 2)}\n`,
    'src/spec.ts': `${generatedImport('type { StackSpec }', '@tamesystems/rondo-stacks/core')}\n\n${generatedImport('rawSpec', '../stack.json')} with { type: 'json' }\n\nexport const STACK_SPEC = rawSpec as unknown as StackSpec\n`,
    'index.ts': `${generatedImport('{ registerRootComponent }', 'expo')}\n\n${generatedImport('{ StandaloneAndroidApp }', './src/App.tsx')}\n\nregisterRootComponent(StandaloneAndroidApp)\n`,
    'README.md': `# ${androidSpec.meta.title} (Android Handheld)\n\n- Android Package: \`${pkg}\`\n- Scanner Preset: \`${options.scannerPreset}\`\n- Default AIS URL: ${options.normalizedAisUrl || 'Configured at sign-in'}\n\n## Build\n\n\`\`\`sh\npnpm install\npnpm --filter @tamesystems/rondo-${slug} prebuild\npnpm --filter @tamesystems/rondo-${slug} android\n\`\`\`\n`,
  }
}

export async function createAndroidProjectBrowserZip(
  options: AndroidProjectOptions,
): Promise<PackagedAndroidZipResult> {
  const slug = normalizeAndroidProjectSlug(options.spec.meta.id)
  const files = buildAndroidProjectFiles(options)
  const encoder = new TextEncoder()
  const entries: BrowserZipEntry[] = Object.entries(files).map(([path, content]) => ({
    path: `${slug}/${path}`,
    data: encoder.encode(content),
  }))
  const bytes = await createBrowserZip(entries)
  return {
    filename: `${slug}-android-${options.version}.zip`,
    bytes,
    files: entries.map((e) => e.path),
  }
}
