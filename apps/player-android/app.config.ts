import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import type { ConfigContext, ExpoConfig } from 'expo/config'
import {
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
  type ConfigPlugin,
} from 'expo/config-plugins'

import { parseStackTrustManifest, stringifyStackTrustManifest } from '@tamesystems/rondo-host'

import { withE1HardwareAndMdm } from './plugins/withE1HardwareAndMdm.ts'
import { withE1IosEnterprise } from './plugins/withE1IosEnterprise.ts'

const BACKUP_EXCLUSIONS = `  <exclude domain="sharedpref" path="SecureStore"/>
  <exclude domain="file" path="SQLite/"/>
  <exclude domain="database" path="."/>`

const BACKUP_XML_FILES: Readonly<Record<string, string>> = {
  'e1_player_backup_rules.xml': `<?xml version="1.0" encoding="utf-8"?>
<full-backup-content>
${BACKUP_EXCLUSIONS}
</full-backup-content>
`,
  'e1_player_data_extraction_rules.xml': `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup>
${BACKUP_EXCLUSIONS}
  </cloud-backup>
  <device-transfer>
${BACKUP_EXCLUSIONS}
  </device-transfer>
</data-extraction-rules>
`,
}

/** Enforces HTTPS-only AIS traffic in production Android builds. */
const withHttpsOnlyTransport: ConfigPlugin<{ readonly allowCleartext: boolean }> = (
  config,
  { allowCleartext },
) =>
  withAndroidManifest(config, (result) => {
    const app = result.modResults.manifest.application?.[0]
    if (!app) {
      throw new Error('Android manifest application entry is required.')
    }
    app.$['android:usesCleartextTraffic'] = allowCleartext ? 'true' : 'false'
    return result
  })

/** Excludes SQLite WAL/SHM ledgers and SecureStore tokens from Android cloud backups. */
const withExcludedSavedWorkBackup: ConfigPlugin = (config) => {
  const manifest = withAndroidManifest(config, (result) => {
    const app = result.modResults.manifest.application?.[0]
    if (!app) {
      throw new Error('Android manifest application entry is required.')
    }
    app.$['android:fullBackupContent'] = '@xml/e1_player_backup_rules'
    app.$['android:dataExtractionRules'] = '@xml/e1_player_data_extraction_rules'
    return result
  })
  return withDangerousMod(manifest, [
    'android',
    async (result) => {
      const xmlDir = join(result.modRequest.platformProjectRoot, 'app/src/main/res/xml')
      await mkdir(xmlDir, { recursive: true })
      for (const [name, content] of Object.entries(BACKUP_XML_FILES)) {
        await writeFile(join(xmlDir, name), content, 'utf8')
      }
      return result
    },
  ])
}

/** Ensures Gradle tracks workspace packages bundled by Metro for Hermes release builds. */
const withMonorepoBundleInputs: ConfigPlugin = (config) =>
  withAppBuildGradle(config, (result) => {
    const startMarker = '// E1 Pages workspace bundle inputs'
    const endMarker = '// End E1 Pages workspace bundle inputs'
    const source = result.modResults.contents
    if (result.modResults.language !== 'groovy') {
      return result
    }
    const start = source.indexOf(startMarker)
    const end = source.indexOf(endMarker, Math.max(0, start))
    const before = start < 0 ? source : source.slice(0, start)
    const after = start < 0 || end < start ? '' : source.slice(end + endMarker.length)
    result.modResults.contents = `${before.trimEnd()}

${startMarker}
tasks.withType(com.facebook.react.tasks.BundleHermesCTask).configureEach {
    inputs.files(fileTree(new File(rootDir, "../../..")) {
        include("packages/*/src/**", "packages/*/package.json")
        include("package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml")
        exclude("**/node_modules/**")
    }).withPropertyName("e1PagesWorkspaceSources").withPathSensitivity(PathSensitivity.RELATIVE)
}
${endMarker}
${after.trimStart()}`
    return result
  })

function readEnvString(key: string): string {
  const env = process.env as Readonly<Record<string, unknown>>
  const raw = env[key]
  return typeof raw === 'string' ? raw.trim() : ''
}

function readTrustManifestEnv(): string | undefined {
  const configured = readEnvString('E1_TRUST_MANIFEST') || readEnvString('RONDO_TRUST_MANIFEST')
  if (configured === '') {
    return undefined
  }
  const source = configured.startsWith('{')
    ? configured
    : readFileSync(resolve(process.cwd(), configured), 'utf8')
  const parsed = parseStackTrustManifest(source)
  if (!parsed.ok) {
    throw new Error(`Invalid Android trust manifest: ${parsed.error}`)
  }
  return stringifyStackTrustManifest(parsed.manifest)
}

export default function createAndroidPlayerConfig({ config }: ConfigContext): ExpoConfig {
  const androidPackage = readEnvString('E1_ANDROID_PACKAGE') || 'org.e1pages.player'
  const allowCleartext = readEnvString('E1_ALLOW_CLEARTEXT') === 'true'
  if (readEnvString('EAS_BUILD_PROFILE') === 'production' && allowCleartext) {
    throw new Error('Production Android builds must enforce HTTPS-only AIS traffic.')
  }
  const trustManifest = readTrustManifestEnv()
  const iosBundleId = readEnvString('E1_IOS_BUNDLE_ID') || androidPackage
  return withE1IosEnterprise(
    withE1HardwareAndMdm(
      withExcludedSavedWorkBackup(
        withMonorepoBundleInputs(
          withHttpsOnlyTransport(
            {
              ...config,
              name: config.name ?? 'Rondo Player',
              slug: config.slug ?? 'e1-player',
              android: {
                ...config.android,
                package: androidPackage,
              },
              ios: {
                ...config.ios,
                bundleIdentifier: iosBundleId,
                supportsTablet: true,
                infoPlist: {
                  ...config.ios?.infoPlist,
                  ITSAppUsesNonExemptEncryption: false,
                  NSAppTransportSecurity: {
                    NSAllowsArbitraryLoads: allowCleartext,
                  },
                },
              },
              extra: {
                ...config.extra,
                defaultAisBaseUrl: readEnvString('E1_AIS_BASE_URL'),
                defaultCatalogUdo: readEnvString('E1_STACK_CATALOG_UDO'),
                ...(trustManifest !== undefined ? { trustManifest } : {}),
              },
            },
            { allowCleartext },
          ),
        ),
      ),
      { androidPackage },
    ),
    { bundleIdentifier: iosBundleId },
  )
}
