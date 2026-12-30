import {
  parseStackTrustManifest,
  renderStackTrustManifestScript,
  TRUST_MANIFEST_FILE,
  type StackTrustManifest,
} from '@tamesystems/rondo-host'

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
  /** Optional pinned Ed25519 trust manifest embedded with the packaged Android project. */
  readonly trustManifest?: StackTrustManifest | undefined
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

function generatedDynamicImport(specifier: string): string {
  return `${'imp'}ort('${specifier}')`
}

function buildPackagedStorageTs(slug: string): string {
  return `${generatedImport('{ createExpoSqliteJournalStore }', '@tamesystems/durable-effects/expo-sqlite')}
${generatedImport('type { StackLockManager, StackRuntimeEnv, StackStorage }', '@tamesystems/rondo-stacks/core')}

interface SqliteDb {
  execAsync(sql: string): Promise<void>
  getAllAsync(sql: string, ...params: readonly (string | number)[]): Promise<readonly unknown[]>
  runAsync(sql: string, ...params: readonly (string | number)[]): Promise<unknown>
  withTransactionAsync(run: () => Promise<void>): Promise<void>
}

async function runImmediate(db: SqliteDb, work: () => Promise<void>): Promise<void> {
  await db.execAsync('BEGIN IMMEDIATE')
  try {
    await work()
    await db.execAsync('COMMIT')
  } catch (caught: unknown) {
    await db.execAsync('ROLLBACK').catch(() => undefined)
    throw caught
  }
}

function createSqliteStorage(db: SqliteDb): StackStorage {
  let ready: Promise<void> | undefined
  const ensureReady = () => {
    ready ??= db
      .execAsync(
        'PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS e1_stack_entries (key TEXT PRIMARY KEY COLLATE BINARY NOT NULL, value TEXT NOT NULL);',
      )
      .then(() => undefined)
    return ready
  }
  return {
    async getItem(key) {
      await ensureReady()
      const rows = await db.getAllAsync('SELECT value FROM e1_stack_entries WHERE key = ? LIMIT 1', key)
      const first = rows[0] as { readonly value?: unknown } | undefined
      return typeof first?.value === 'string' ? first.value : null
    },
    async setItem(key, value) {
      await ensureReady()
      await runImmediate(db, async () => {
        await db.runAsync(
          'INSERT INTO e1_stack_entries (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          key,
          value,
        )
      })
    },
    async removeItem(key) {
      await ensureReady()
      await runImmediate(db, async () => {
        await db.runAsync('DELETE FROM e1_stack_entries WHERE key = ?', key)
      })
    },
  }
}

function createLocks(): StackLockManager {
  const tails = new Map<string, Promise<unknown>>()
  return {
    async request(name, options, callback) {
      const existing = tails.get(name)
      if (options.ifAvailable === true && existing !== undefined) {
        return await callback(null)
      }
      const prev = existing ?? Promise.resolve()
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const next = prev.catch(() => undefined).then(() => gate)
      tails.set(name, next)
      await prev.catch(() => undefined)
      try {
        return await callback({ name })
      } finally {
        release()
        if (tails.get(name) === next) {
          tails.delete(name)
        }
      }
    },
  }
}

export async function openStandaloneRuntimeEnv(options?: {
  readonly allowUnqualifiedWrites?: boolean | undefined
}): Promise<StackRuntimeEnv> {
  const sqlite = await ${generatedDynamicImport('expo-sqlite')}
  const cryptoMod = await ${generatedDynamicImport('expo-crypto')}
  const db = await sqlite.openDatabaseAsync(${JSON.stringify(`${slug}.db`)})
  const storage = createSqliteStorage(db)
  const locks = createLocks()
  const journalStore = createExpoSqliteJournalStore(db)
  const allowWrites = options?.allowUnqualifiedWrites === true
  return {
    ownerId: cryptoMod.randomUUID(),
    storage: () => storage,
    locks: () => locks,
    journalStore,
    mutationDurability: allowWrites ? 'accept-best-effort' : 'strict',
    durabilityPolicyMessage:
      'Write blocked: device journal storage is not qualified for durable writes. Enable allowUnqualifiedWrites explicitly for this deployment or restore qualified storage.',
    effectMode: allowWrites ? 'live' : 'read-only',
    now: () => Date.now(),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
}
`
}

function buildPackagedAppTsx(title: string, defaultAisUrl: string, deviceName: string): string {
  return `/** @jsxImportSource react */
${generatedImport('{ useState }', 'react')}

${generatedImport('{ connectAisRest, createAisTokenAuthClient, parseAisEndpoint, type EnterpriseOne }', '@tamesystems/rondo-host')}
${generatedImport('type { StackRuntimeEnv }', '@tamesystems/rondo-stacks/core')}
${generatedImport('{ FullWidthActions, NativeButton, NativeStackRenderer, NativeTextField, NativeThemeProvider, Notice, WorkflowFrame }', '@tamesystems/rondo-ui-native')}
${generatedImport('{ STACK_SPEC }', './spec.ts')}
${generatedImport('{ openStandaloneRuntimeEnv }', './storage.ts')}

export function StandaloneAndroidApp() {
  const [aisUrl, setAisUrl] = useState(${JSON.stringify(defaultAisUrl)})
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [environment, setEnvironment] = useState('JDV920')
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [e1, setE1] = useState<EnterpriseOne | undefined>()
  const [runtimeEnv, setRuntimeEnv] = useState<StackRuntimeEnv | undefined>()

  const signIn = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const baseUrl = parseAisEndpoint(aisUrl)
      const auth = createAisTokenAuthClient({ baseUrl, deviceName: ${JSON.stringify(deviceName)} })
      const session = await auth.login({ username: username.trim(), password, environment: environment.trim() })
      const env = await openStandaloneRuntimeEnv()
      setRuntimeEnv(env)
      setE1(connectAisRest({ auth: { mode: 'token', session } }))
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <NativeThemeProvider>
      {e1 && runtimeEnv ? (
        <NativeStackRenderer spec={STACK_SPEC} enterpriseOne={e1} runtimeEnv={runtimeEnv} />
      ) : (
        <WorkflowFrame title={${JSON.stringify(title)}} subtitle="Sign in to JD Edwards AIS">
          {error ? <Notice message={error} title="Sign in failed" tone="danger" /> : null}
          <NativeTextField label="AIS URL" value={aisUrl} onChangeText={setAisUrl} />
          <NativeTextField label="Environment" value={environment} onChangeText={setEnvironment} />
          <NativeTextField label="User ID" value={username} onChangeText={setUsername} />
          <NativeTextField label="Password" value={password} onChangeText={setPassword} secureTextEntry />
          <FullWidthActions>
            <NativeButton label={busy ? 'Signing in...' : 'Sign in'} onPress={() => void signIn()} disabled={busy} />
          </FullWidthActions>
        </WorkflowFrame>
      )}
    </NativeThemeProvider>
  )
}
`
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
  const trustManifest =
    options.trustManifest !== undefined ? parseStackTrustManifest(options.trustManifest) : undefined
  if (trustManifest !== undefined && !trustManifest.ok) {
    throw new Error(trustManifest.error)
  }
  const trustFiles: Record<string, string> =
    trustManifest?.ok === true
      ? {
          [TRUST_MANIFEST_FILE]: renderStackTrustManifestScript(trustManifest.manifest),
          'src/trust.ts': `${generatedImport('type { StackTrustManifest }', '@tamesystems/rondo-host')}\n\nexport const TRUST_MANIFEST: StackTrustManifest = ${JSON.stringify(trustManifest.manifest, null, 2)}\n`,
        }
      : {}
  return {
    ...trustFiles,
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
          '@tamesystems/durable-effects': '^0.1.0',
          '@tamesystems/rondo-host': '^0.1.0',
          '@tamesystems/rondo-stacks': '^0.1.0',
          '@tamesystems/rondo-ui': '^0.1.0',
          '@tamesystems/rondo-ui-native': '^0.1.0',
          expo: '58.1.5',
          'expo-audio': '~58.0.12',
          'expo-constants': '~58.0.16',
          'expo-crypto': '~58.0.9',
          'expo-file-system': '~58.0.18',
          'expo-haptics': '~58.0.8',
          'expo-linking': '~58.0.18',
          'expo-secure-store': '~58.0.3',
          'expo-sharing': '~58.0.25',
          'expo-sqlite': '~58.0.20',
          'expo-web-browser': '~58.1.0',
          react: '19.3.1',
          'react-native': '0.89.1',
          'react-native-safe-area-context': '~5.11.1',
        },
        devDependencies: {
          '@types/react': '^19.3.4',
          typescript: '^7.1.2',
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
    'tsconfig.json': `${JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          exactOptionalPropertyTypes: true,
          jsx: 'react-jsx',
          module: 'ESNext',
          moduleResolution: 'bundler',
          allowImportingTsExtensions: true,
          noEmit: true,
          skipLibCheck: true,
        },
        include: ['index.ts', 'src/**/*.ts', 'src/**/*.tsx'],
      },
      null,
      2,
    )}\n`,
    'metro.config.cjs': `const { getDefaultConfig } = require('expo/metro-config')\nmodule.exports = getDefaultConfig(__dirname)\n`,
    'stack.json': `${JSON.stringify(androidSpec, null, 2)}\n`,
    'src/spec.ts': `${generatedImport('type { StackSpec }', '@tamesystems/rondo-stacks/core')}\n\n${generatedImport('rawSpec', '../stack.json')} with { type: 'json' }\n\nexport const STACK_SPEC = rawSpec as unknown as StackSpec\n`,
    'src/storage.ts': buildPackagedStorageTs(slug),
    'src/App.tsx': buildPackagedAppTsx(
      androidSpec.meta.title,
      options.normalizedAisUrl,
      `${slug}-android`,
    ),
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
