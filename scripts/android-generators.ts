import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { parseAisEndpoint } from '../packages/rondo-host/src/index.ts'
import { hasLintErrors, lintStackSpec, type StackSpec } from '../packages/rondo-stacks/src/core.ts'

export type BuildTarget = 'e1' | 'android' | 'ios' | 'ignition'
export type AndroidScannerPreset =
  | 'keyboard-wedge'
  | 'zebra-datawedge'
  | 'honeywell-intent'
  | 'camera'

/** Built-in generic multi-target warehouse transfer sample for CLI bake/eject quickstarts. */
export const HANDHELD_TRANSFER_SAMPLE: StackSpec = {
  version: 1,
  meta: {
    id: 'handheld-transfer',
    title: 'Warehouse Inventory Transfer',
    subtitle: 'Scan item, lot, or location and post a confirmed JDE transfer',
    targets: ['e1', 'android'],
  },
  orchestrations: {
    lookupStock: {
      name: 'ORCH_GET_ITEM_AVAILABILITY',
      label: 'Check On-Hand Stock',
      mode: 'query',
      inputFormat: 'inputs',
      resultPath: 'rows',
    },
    postTransfer: {
      name: 'ORCH_INVENTORY_TRANSFER',
      label: 'Post Inventory Transfer',
      mode: 'mutation',
      inputFormat: 'inputs',
      confirmTitle: 'Post inventory transfer?',
      confirmMessage: 'Move this quantity in JD Edwards EnterpriseOne?',
      confirmActionLabel: 'Post Transfer',
    },
  },
  initialState: {
    branchPlant: '30',
    scanInput: '',
    itemNumber: '',
    fromLocation: '',
    toLocation: '',
    quantity: '1',
    stockRows: [],
  },
  initialCard: 'transfer',
  cards: [
    {
      id: 'transfer',
      title: 'Transfer',
      blocks: [
        {
          kind: 'form',
          id: 'transfer-form',
          fields: [
            {
              id: 'f-scan',
              kind: 'scan',
              label: 'Scan Barcode',
              stateKey: 'scanInput',
              clearOnScan: true,
              scanRules: [
                {
                  id: 'r-loc',
                  label: 'Location',
                  tone: 'info',
                  prefix: 'LOC-',
                  stripPrefix: true,
                  targetStateKey: 'toLocation',
                },
                {
                  id: 'r-item',
                  label: 'Item',
                  tone: 'success',
                  pattern: '^.+$',
                  targetStateKey: 'itemNumber',
                },
              ],
              onScan: [
                {
                  type: 'callOrchestration',
                  binding: 'lookupStock',
                  inputs: {
                    BranchPlant: { $state: 'branchPlant' },
                    ItemNumber: { $state: 'itemNumber' },
                  },
                  targetStateKey: 'stockRows',
                },
              ],
            },
            {
              id: 'f-item',
              kind: 'text',
              label: 'Item Number',
              stateKey: 'itemNumber',
              required: true,
            },
            {
              id: 'f-qty',
              kind: 'quantity',
              label: 'Quantity',
              stateKey: 'quantity',
              unit: 'EA',
              min: 0,
              step: 1,
              required: true,
            },
            {
              id: 'f-to',
              kind: 'text',
              label: 'To Location',
              stateKey: 'toLocation',
              required: true,
            },
          ],
          actions: [
            {
              id: 'btn-post',
              label: 'Post Transfer',
              variant: 'primary',
              actions: [
                {
                  type: 'callOrchestration',
                  binding: 'postTransfer',
                  confirm: true,
                  inputs: {
                    BranchPlant: { $state: 'branchPlant' },
                    ItemNumber: { $state: 'itemNumber' },
                    FromLocation: { $state: 'fromLocation' },
                    ToLocation: { $state: 'toLocation' },
                    Quantity: { $state: 'quantity' },
                  },
                },
              ],
            },
          ],
        },
        {
          kind: 'table',
          id: 'stock-table',
          title: 'On-Hand Stock',
          rowsPath: 'stockRows',
          mobileCardTemplate: {
            titleKey: 'F41021_LOCN',
            subtitleKey: 'F41021_LOTN',
            metricKey: 'F41021_PQOH',
          },
          columns: [
            { key: 'F41021_LOCN', label: 'Location' },
            { key: 'F41021_LOTN', label: 'Lot' },
            { key: 'F41021_PQOH', label: 'On Hand', format: 'number' },
          ],
        },
      ],
    },
  ],
}

const ANDROID_PACKAGE_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/
const VALID_SCANNERS: ReadonlySet<string> = new Set([
  'keyboard-wedge',
  'zebra-datawedge',
  'honeywell-intent',
  'camera',
])

export function isValidAndroidPackage(pkg: string): boolean {
  return ANDROID_PACKAGE_RE.test(pkg)
}

export function normalizeAndroidSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
  return cleaned !== '' && /^[a-z]/.test(cleaned) ? cleaned : `e1-${cleaned || 'app'}`
}

export function defaultAndroidPackageForSlug(slug: string): string {
  const segment = normalizeAndroidSlug(slug).replaceAll('-', '_')
  return `org.e1pages.${segment}`
}

export type ScannerPresetParseResult =
  | { readonly ok: true; readonly value: AndroidScannerPreset }
  | { readonly ok: false; readonly error: string }

export function parseScannerPreset(raw: string | undefined): ScannerPresetParseResult {
  if (raw === undefined || raw === '') {
    return { ok: true, value: 'keyboard-wedge' }
  }
  if (!VALID_SCANNERS.has(raw)) {
    return {
      ok: false,
      error: `Unsupported --scanner="${raw}". Use keyboard-wedge, zebra-datawedge, honeywell-intent, or camera.`,
    }
  }
  return { ok: true, value: raw as AndroidScannerPreset }
}

export function assertAndroidSpecCompatible(spec: StackSpec): StackSpec {
  const androidChecked: StackSpec = {
    ...spec,
    meta: { ...spec.meta, targets: ['android'] },
  }
  const findings = lintStackSpec(androidChecked)
  if (hasLintErrors(findings)) {
    const errors = findings
      .filter((finding) => finding.severity === 'error')
      .map((finding) => `${finding.location}: ${finding.message}`)
    throw new Error(`Android preflight failed: ${errors.join('; ')}`)
  }
  return {
    ...spec,
    meta: {
      ...spec.meta,
      targets: spec.meta.targets?.includes('android')
        ? spec.meta.targets
        : [...(spec.meta.targets ?? ['e1']), 'android'],
    },
  }
}

export interface AndroidProjectOptions {
  readonly slug: string
  readonly title: string
  readonly version: string
  readonly androidPackage: string
  readonly defaultAisUrl: string
  readonly scannerPreset: AndroidScannerPreset
  readonly monorepoRelativeRoot: string
  readonly mode: 'baked' | 'ejected'
}

function buildPackageJson(opts: AndroidProjectOptions): string {
  const manifest = {
    name: `@tamesystems/rondo-${opts.slug}`,
    version: opts.version.replace(/^v/, '').replace(/[^0-9A-Za-z.-]/g, '') || '1.0.0',
    private: true,
    type: 'module',
    main: 'index.ts',
    scripts: {
      android: 'expo run:android',
      ios: 'expo run:ios',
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
    devDependencies: {
      '@expo/metro-config': 'catalog:',
      '@types/node': 'catalog:',
      '@types/react': 'catalog:',
      'test-renderer': 'catalog:',
      typescript: 'catalog:',
      'vite-plus': 'catalog:',
    },
  }
  return `${JSON.stringify(manifest, null, 2)}\n`
}

function buildAppJson(opts: AndroidProjectOptions): string {
  const scheme = opts.slug.replaceAll(/[^a-z0-9]/g, '')
  const appJson = {
    expo: {
      name: opts.title,
      slug: opts.slug,
      version: '1.0.0',
      scheme: scheme || 'e1app',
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
        [
          'expo-secure-store',
          {
            configureAndroidBackup: false,
          },
        ],
      ],
      android: {
        package: opts.androidPackage,
        predictiveBackGestureEnabled: true,
      },
      ios: {
        bundleIdentifier: opts.androidPackage,
        supportsTablet: true,
        infoPlist: {
          ITSAppUsesNonExemptEncryption: false,
          NSAppTransportSecurity: { NSAllowsArbitraryLoads: false },
          NSCameraUsageDescription:
            'Allow this JD Edwards app to scan barcodes and attach photos to Media Objects.',
        },
      },
    },
  }
  return `${JSON.stringify(appJson, null, 2)}\n`
}

function buildEasJson(): string {
  const eas = {
    cli: { version: '>= 16.0.0', appVersionSource: 'local' },
    build: {
      preview: {
        distribution: 'internal',
        android: { buildType: 'apk' },
        ios: { enterpriseProvisioning: 'adhoc' },
      },
      production: {
        android: { buildType: 'app-bundle' },
        ios: { enterpriseProvisioning: 'universal' },
      },
    },
  }
  return `${JSON.stringify(eas, null, 2)}\n`
}

function buildAppConfigTs(opts: AndroidProjectOptions): string {
  const backupPrefix = opts.slug.replaceAll('-', '_')
  return `import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { ConfigContext, ExpoConfig } from 'expo/config'
import {
  withAndroidManifest,
  withDangerousMod,
  type ConfigPlugin,
} from 'expo/config-plugins'

const BACKUP_EXCLUSIONS = \`  <exclude domain="sharedpref" path="SecureStore"/>
  <exclude domain="file" path="SQLite/"/>
  <exclude domain="database" path="."/>\`

const BACKUP_FILES: Readonly<Record<string, string>> = {
  '${backupPrefix}_backup_rules.xml': \`<?xml version="1.0" encoding="utf-8"?>
<full-backup-content>
\${BACKUP_EXCLUSIONS}
</full-backup-content>
\`,
  '${backupPrefix}_data_extraction_rules.xml': \`<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup>
\${BACKUP_EXCLUSIONS}
  </cloud-backup>
  <device-transfer>
\${BACKUP_EXCLUSIONS}
  </device-transfer>
</data-extraction-rules>
\`,
}

const withHttpsAndBackupGuard: ConfigPlugin<{ readonly allowCleartext: boolean }> = (
  config,
  { allowCleartext },
) => {
  const manifest = withAndroidManifest(config, (result) => {
    const app = result.modResults.manifest.application?.[0]
    if (!app) {
      throw new Error('Android manifest application entry is required.')
    }
    app.$['android:usesCleartextTraffic'] = allowCleartext ? 'true' : 'false'
    app.$['android:fullBackupContent'] = '@xml/${backupPrefix}_backup_rules'
    app.$['android:dataExtractionRules'] = '@xml/${backupPrefix}_data_extraction_rules'
    return result
  })
  return withDangerousMod(manifest, [
    'android',
    async (result) => {
      const xmlDir = join(result.modRequest.platformProjectRoot, 'app/src/main/res/xml')
      await mkdir(xmlDir, { recursive: true })
      for (const [name, content] of Object.entries(BACKUP_FILES)) {
        await writeFile(join(xmlDir, name), content, 'utf8')
      }
      return result
    },
  ])
}

function readEnv(key: string): string {
  const raw = (process.env as Readonly<Record<string, unknown>>)[key]
  return typeof raw === 'string' ? raw.trim() : ''
}

export default function createAppConfig({ config }: ConfigContext): ExpoConfig {
  const allowCleartext = readEnv('E1_ALLOW_CLEARTEXT') === 'true'
  if (readEnv('EAS_BUILD_PROFILE') === 'production' && allowCleartext) {
    throw new Error('Production Android builds require HTTPS-only AIS traffic.')
  }
  return withHttpsAndBackupGuard(
    {
      ...config,
      name: config.name ?? ${JSON.stringify(opts.title)},
      slug: config.slug ?? ${JSON.stringify(opts.slug)},
      android: {
        ...config.android,
        package: readEnv('E1_ANDROID_PACKAGE') || ${JSON.stringify(opts.androidPackage)},
      },
      extra: {
        ...config.extra,
        defaultAisBaseUrl: readEnv('E1_AIS_BASE_URL') || ${JSON.stringify(opts.defaultAisUrl)},
        scannerPreset: ${JSON.stringify(opts.scannerPreset)},
      },
    },
    { allowCleartext },
  )
}
`
}

function buildMetroConfigCjs(monorepoRelativeRoot: string): string {
  return `const path = require('node:path')
const { getDefaultConfig } = require('@expo/metro-config')

const projectRoot = __dirname
const monorepoRoot = path.resolve(projectRoot, ${JSON.stringify(monorepoRelativeRoot)})

const config = getDefaultConfig(projectRoot)
config.watchFolders = [monorepoRoot]
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(monorepoRoot, 'node_modules'),
]

module.exports = config
`
}

function buildTsConfigJson(monorepoRelativeRoot: string): string {
  return `${JSON.stringify(
    {
      extends: `${monorepoRelativeRoot}/tsconfig.json`,
      compilerOptions: {
        jsx: 'react-jsx',
        jsxImportSource: 'react',
        types: ['node'],
      },
      include: ['index.ts', 'app.config.ts', 'src'],
      exclude: [],
    },
    null,
    2,
  )}\n`
}

function buildRuntimeStorageTs(slug: string): string {
  return `import type { StackLockManager, StackRuntimeEnv, StackStorage } from '@tamesystems/rondo-stacks/core'

interface SqliteDb {
  execAsync(sql: string): Promise<void>
  getAllAsync(sql: string, ...params: readonly (string | number)[]): Promise<readonly unknown[]>
  runAsync(sql: string, ...params: readonly (string | number)[]): Promise<unknown>
  withTransactionAsync(run: () => Promise<void>): Promise<void>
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
      await db.withTransactionAsync(async () => {
        await db.runAsync(
          'INSERT INTO e1_stack_entries (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          key,
          value,
        )
      })
    },
    async removeItem(key) {
      await ensureReady()
      await db.withTransactionAsync(async () => {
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

export async function openStandaloneRuntimeEnv(): Promise<StackRuntimeEnv> {
  const sqlite = await import('expo-sqlite')
  const cryptoMod = await import('expo-crypto')
  const db = await sqlite.openDatabaseAsync(${JSON.stringify(`${slug}.db`)})
  const storage = createSqliteStorage(db)
  const locks = createLocks()
  return {
    ownerId: cryptoMod.randomUUID(),
    storage: () => storage,
    locks: () => locks,
    now: () => Date.now(),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
    effectMode: 'live',
  }
}
`
}

function buildStandaloneAppTsx(opts: AndroidProjectOptions, specImportPath: string): string {
  return `/** @jsxImportSource react */
import { useEffect, useState } from 'react'

import {
  connectAisRest,
  createAisTokenAuthClient,
  parseAisEndpoint,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import type { StackRuntimeEnv } from '@tamesystems/rondo-stacks/core'
import {
  FullWidthActions,
  NativeButton,
  NativeStackRenderer,
  NativeTextField,
  NativeThemeProvider,
  Notice,
  Surface,
  WorkflowFrame,
} from '@tamesystems/rondo-ui-native'

import { STACK_SPEC } from ${JSON.stringify(specImportPath)}
import { openStandaloneRuntimeEnv } from './storage.ts'

export interface StandaloneAndroidAppProps {
  readonly defaultAisBaseUrl?: string | undefined
  readonly enterpriseOne?: EnterpriseOne | undefined
  readonly runtimeEnv?: StackRuntimeEnv | undefined
}

export function StandaloneAndroidApp({
  defaultAisBaseUrl = ${JSON.stringify(opts.defaultAisUrl)},
  enterpriseOne: providedEnterpriseOne,
  runtimeEnv: providedRuntimeEnv,
}: StandaloneAndroidAppProps) {
  const [e1, setE1] = useState<EnterpriseOne | undefined>(providedEnterpriseOne)
  const [deviceRuntimeEnv, setDeviceRuntimeEnv] = useState<StackRuntimeEnv | undefined>(undefined)
  const runtimeEnv = providedRuntimeEnv ?? deviceRuntimeEnv
  const [baseUrl, setBaseUrl] = useState(defaultAisBaseUrl)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [environment, setEnvironment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (e1 === undefined || runtimeEnv !== undefined) {
      return
    }
    let active = true
    void openStandaloneRuntimeEnv().then(
      (env) => {
        if (active) {
          setDeviceRuntimeEnv(env)
        }
      },
      (caught: unknown) => {
        if (active) {
          setError(caught instanceof Error ? caught.message : 'Unable to open device storage.')
          setE1(undefined)
        }
      },
    )
    return () => {
      active = false
    }
  }, [e1, runtimeEnv])

  const handleSignIn = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const endpoint = parseAisEndpoint(baseUrl)
      const auth = createAisTokenAuthClient({
        baseUrl: endpoint,
        deviceName: ${JSON.stringify(`${opts.slug}-android`)},
      })
      const session = await auth.login({
        username: username.trim(),
        password,
        environment: environment.trim() || undefined,
      })
      setE1(connectAisRest({ baseUrl: session.endpoint, auth: { mode: 'token', session } }))
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : 'Unable to sign in to JD Edwards.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <NativeThemeProvider>
      {e1 === undefined || runtimeEnv === undefined ? (
        <WorkflowFrame subtitle="JD Edwards EnterpriseOne Handheld" title={STACK_SPEC.meta.title}>
          {error ? <Notice message={error} title="Sign in failed" tone="danger" /> : null}
          <Surface>
            <NativeTextField
              label="AIS Server URL (HTTPS)"
              onChangeText={setBaseUrl}
              placeholder="https://ais.example.com"
              required
              testID="standalone-ais-url"
              value={baseUrl}
            />
            <NativeTextField
              label="JDE User ID"
              onChangeText={setUsername}
              placeholder="Enter user ID"
              required
              testID="standalone-user"
              value={username}
            />
            <NativeTextField
              label="Password"
              onChangeText={setPassword}
              placeholder="Enter password"
              required
              secureTextEntry
              testID="standalone-password"
              value={password}
            />
            <NativeTextField
              label="Environment (Optional)"
              onChangeText={setEnvironment}
              placeholder="e.g. JPD920"
              testID="standalone-env"
              value={environment}
            />
            <FullWidthActions>
              <NativeButton
                busy={busy || e1 !== undefined}
                busyLabel={e1 === undefined ? 'Signing in…' : 'Opening device storage…'}
                fullWidth
                label="Sign In"
                onPress={() => void handleSignIn()}
                testID="standalone-submit"
                variant="filled"
              />
            </FullWidthActions>
          </Surface>
        </WorkflowFrame>
      ) : (
        <NativeStackRenderer
          enterpriseOne={e1}
          onBack={() => setE1(undefined)}
          runtimeEnv={runtimeEnv}
          scanner={{ scannerMode: ${JSON.stringify(opts.scannerPreset !== 'camera')} }}
          spec={STACK_SPEC}
        />
      )}
    </NativeThemeProvider>
  )
}
`
}

function buildStandaloneTestTsx(title: string): string {
  return `/** @jsxImportSource react */
import { act } from 'react'
import { createRoot } from 'test-renderer'
import { describe, expect, it } from 'vite-plus/test'

import { StandaloneAndroidApp } from './App.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe(${JSON.stringify(title)}, () => {
  it('renders the handheld sign-in screen when no JDE session is provided', () => {
    const root = createRoot({ textComponentTypes: ['Text'] })
    act(() => {
      root.render(<StandaloneAndroidApp />)
    })
    const json = JSON.stringify(root.container.toJSON())
    expect(json).toContain(${JSON.stringify(title)})
    expect(json).toContain('Sign In')
    act(() => {
      root.unmount()
    })
  })
})
`
}

function buildReadmeMd(opts: AndroidProjectOptions): string {
  return `# ${opts.title} (Android Handheld)

Generated by E1 Pages (${opts.mode === 'baked' ? 'Mode B Standalone Baked APK/AAB' : 'Level 5 Ejected Expo Project'}).

- **Android Package:** \`${opts.androidPackage}\`
- **Default Scanner Preset:** \`${opts.scannerPreset}\`
- **Default AIS URL:** ${opts.defaultAisUrl ? `\`${opts.defaultAisUrl}\`` : 'Configured at sign-in'}

## Build Commands

\`\`\`sh
pnpm install
pnpm --filter @tamesystems/rondo-${opts.slug} prebuild
pnpm --filter @tamesystems/rondo-${opts.slug} android
# Or build a signed release APK / AAB with EAS or Gradle:
# eas build --platform android --profile preview
# eas build --platform android --profile production
\`\`\`
`
}

function buildCommonAndroidFiles(
  opts: AndroidProjectOptions,
  spec: StackSpec,
): Record<string, string> {
  const files: Record<string, string> = {
    'package.json': buildPackageJson(opts),
    'app.json': buildAppJson(opts),
    'app.config.ts': buildAppConfigTs(opts),
    'eas.json': buildEasJson(),
    'metro.config.cjs': buildMetroConfigCjs(opts.monorepoRelativeRoot),
    'tsconfig.json': buildTsConfigJson(opts.monorepoRelativeRoot),
    'index.ts': `import { registerRootComponent } from 'expo'\n\nimport { StandaloneAndroidApp } from './src/App.tsx'\n\nregisterRootComponent(StandaloneAndroidApp)\n`,
    'src/storage.ts': buildRuntimeStorageTs(opts.slug),
    'src/App.tsx': buildStandaloneAppTsx(opts, './spec.ts'),
    'src/App.test.tsx': buildStandaloneTestTsx(opts.title),
    'README.md': buildReadmeMd(opts),
  }
  if (opts.mode === 'baked') {
    files['stack.json'] = `${JSON.stringify(spec, null, 2)}\n`
    files['src/spec.ts'] =
      `import type { StackSpec } from '@tamesystems/rondo-stacks/core'\n\nimport rawSpec from '../stack.json' with { type: 'json' }\n\nexport const STACK_SPEC = rawSpec as unknown as StackSpec\n`
  } else {
    files['src/spec.ts'] =
      `import type { StackSpec } from '@tamesystems/rondo-stacks/core'\n\nexport const STACK_SPEC: StackSpec = ${JSON.stringify(spec, null, 2)}\n`
  }
  return files
}

function validateAndroidOptions(options: {
  readonly androidPackage?: string | undefined
  readonly defaultAisUrl?: string | undefined
  readonly slug: string
}): { readonly androidPackage: string; readonly defaultAisUrl: string } {
  const androidPackage =
    options.androidPackage?.trim() || defaultAndroidPackageForSlug(options.slug)
  if (!isValidAndroidPackage(androidPackage)) {
    throw new Error(
      `Invalid Android package "${androidPackage}". Use reverse-DNS lowercase segments like org.example.warehouse.`,
    )
  }
  const rawUrl = options.defaultAisUrl?.trim() ?? ''
  const defaultAisUrl = rawUrl !== '' ? parseAisEndpoint(rawUrl) : ''
  return { androidPackage, defaultAisUrl }
}

function writeProjectFiles(outputDir: string, files: Readonly<Record<string, string>>): string[] {
  const written: string[] = []
  for (const [relativePath, content] of Object.entries(files)) {
    const target = join(outputDir, relativePath)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
    written.push(relativePath)
  }
  return written
}

export interface BakeAndroidRequest {
  readonly spec: StackSpec
  readonly outputDir: string
  readonly version: string
  readonly androidPackage?: string | undefined
  readonly defaultAisUrl?: string | undefined
  readonly scannerPreset?: AndroidScannerPreset | undefined
  readonly monorepoRelativeRoot?: string | undefined
}

/** Mode B Android Baker: stamps a validated StackSpec into a standalone Expo/Gradle APK/AAB project. */
export function bakeAndroidStackProject(req: BakeAndroidRequest): {
  readonly outputDir: string
  readonly androidPackage: string
  readonly files: readonly string[]
} {
  const compatible = assertAndroidSpecCompatible(req.spec)
  const slug = normalizeAndroidSlug(compatible.meta.id)
  const { androidPackage, defaultAisUrl } = validateAndroidOptions({
    slug,
    androidPackage: req.androidPackage,
    defaultAisUrl: req.defaultAisUrl,
  })
  const opts: AndroidProjectOptions = {
    slug,
    title: compatible.meta.title,
    version: req.version,
    androidPackage,
    defaultAisUrl,
    scannerPreset: req.scannerPreset ?? 'keyboard-wedge',
    monorepoRelativeRoot: req.monorepoRelativeRoot ?? '../..',
    mode: 'baked',
  }
  const files = buildCommonAndroidFiles(opts, compatible)
  const written = writeProjectFiles(req.outputDir, files)
  return { outputDir: req.outputDir, androidPackage, files: written }
}

export interface EjectAndroidRequest {
  readonly root: string
  readonly slug: string
  readonly spec: StackSpec
  readonly androidPackage?: string | undefined
  readonly defaultAisUrl?: string | undefined
  readonly scannerPreset?: AndroidScannerPreset | undefined
}

/** Level 5 Android Eject: graduates a validated StackSpec into an editable Expo/RN app under `apps/<slug>`. */
export function ejectAndroidStack({
  root,
  slug,
  spec,
  androidPackage: rawPkg,
  defaultAisUrl: rawUrl,
  scannerPreset = 'keyboard-wedge',
}: EjectAndroidRequest): string[] {
  const compatible = assertAndroidSpecCompatible(spec)
  const appDir = join(root, 'apps', slug)
  if (existsSync(appDir)) {
    throw new Error(`apps/${slug} already exists.`)
  }
  const { androidPackage, defaultAisUrl } = validateAndroidOptions({
    slug,
    androidPackage: rawPkg,
    defaultAisUrl: rawUrl,
  })
  const opts: AndroidProjectOptions = {
    slug,
    title: compatible.meta.title,
    version: '1.0.0',
    androidPackage,
    defaultAisUrl,
    scannerPreset,
    monorepoRelativeRoot: '../..',
    mode: 'ejected',
  }
  const files = buildCommonAndroidFiles(opts, compatible)
  const written = writeProjectFiles(appDir, files)
  return written.map((rel) => `apps/${slug}/${rel}`)
}
