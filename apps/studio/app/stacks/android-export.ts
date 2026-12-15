import { parseAisEndpoint, type StackTrustManifest } from '@tamesystems/rondo-host'
import {
  ANDROID_PACKAGE_PATTERN,
  buildAndroidExportCommands as buildPackagedAndroidExportCommands,
  createAndroidProjectBrowserZip,
  defaultAndroidPackageForStack,
  normalizeAndroidProjectSlug,
  type PackagedAndroidScannerPreset,
  type PackagedAndroidZipResult,
} from '@tamesystems/rondo-packager/android'
import {
  hasLintErrors,
  lintStackSpec,
  type LintFinding,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

export { defaultAndroidPackageForStack, normalizeAndroidProjectSlug }
export type StudioAndroidScannerPreset = PackagedAndroidScannerPreset
export type BakedAndroidZipResult = PackagedAndroidZipResult

export interface AndroidExportConfig {
  readonly androidPackage: string
  readonly defaultAisUrl: string
  readonly scannerPreset: StudioAndroidScannerPreset
  readonly trustManifest?: StackTrustManifest | undefined
}

export interface AndroidExportReadiness {
  readonly ok: boolean
  readonly errors: readonly string[]
  readonly warnings: readonly LintFinding[]
  readonly normalizedAisUrl: string
}

/** Validates Android preflight compatibility, reverse-DNS package ID, and HTTPS AIS URL. */
export function inspectAndroidExportReadiness(
  spec: StackSpec,
  config: AndroidExportConfig,
): AndroidExportReadiness {
  const errors: string[] = []
  const androidChecked: StackSpec = {
    ...spec,
    meta: { ...spec.meta, targets: ['android'] },
  }
  const findings = lintStackSpec(androidChecked)
  if (hasLintErrors(findings)) {
    for (const f of findings) {
      if (f.severity === 'error') {
        errors.push(`${f.location}: ${f.message}`)
      }
    }
  }
  const pkg = config.androidPackage.trim()
  if (!ANDROID_PACKAGE_PATTERN.test(pkg)) {
    errors.push(
      'Android package ID must use lowercase reverse-DNS segments (e.g. org.example.warehouse).',
    )
  }
  let normalizedAisUrl = ''
  const rawUrl = config.defaultAisUrl.trim()
  if (rawUrl !== '') {
    try {
      normalizedAisUrl = parseAisEndpoint(rawUrl)
    } catch (caught: unknown) {
      errors.push(caught instanceof Error ? caught.message : 'AIS server URL must use HTTPS.')
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    warnings: findings.filter((f) => f.severity === 'warning'),
    normalizedAisUrl,
  }
}

/** Builds copyable CLI commands for Mode B Android bake and Level 5 Expo eject. */
export function buildAndroidExportCommands(
  spec: StackSpec,
  config: AndroidExportConfig,
): { readonly bakeCommand: string; readonly ejectCommand: string } {
  return buildPackagedAndroidExportCommands({
    specId: spec.meta.id,
    androidPackage: config.androidPackage,
    defaultAisUrl: config.defaultAisUrl,
    scannerPreset: config.scannerPreset,
  })
}

/** Bakes a Mode B standalone Expo/Android project archive directly in the browser via `@tamesystems/rondo-packager/android`. */
export async function bakeAndroidProjectBrowserZip(
  spec: StackSpec,
  version: string,
  config: AndroidExportConfig,
): Promise<BakedAndroidZipResult> {
  const readiness = inspectAndroidExportReadiness(spec, config)
  if (!readiness.ok) {
    throw new Error(readiness.errors[0] ?? 'Stack is not ready for Android export.')
  }
  return createAndroidProjectBrowserZip({
    spec,
    version,
    androidPackage: config.androidPackage,
    normalizedAisUrl: readiness.normalizedAisUrl,
    scannerPreset: config.scannerPreset,
    ...(config.trustManifest !== undefined ? { trustManifest: config.trustManifest } : {}),
  })
}
