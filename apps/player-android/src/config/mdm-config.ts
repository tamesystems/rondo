import { NativeModules } from 'react-native'

import {
  parseAisEndpoint,
  type ParseAisEndpointOptions,
  type StackTrustManifest,
} from '@tamesystems/rondo-host'
import {
  DEFAULT_STACK_CATALOG_CONFIG,
  type StackCatalogConfig,
} from '@tamesystems/rondo-stacks/core'

import type { ScannerDriverKind } from '../hardware/scanner-driver.ts'
import { readAndroidTrustManifest } from './trust-config.ts'

// Android Enterprise Managed Configurations (MDM AppConfig for Intune, SOTI MobiControl,
// Workspace ONE) + Expo app.json `extra` bootstrap so plant operators never type server URLs.

export interface AndroidOidcConfig {
  readonly issuer?: string | undefined
  readonly authorizeEndpoint?: string | undefined
  readonly tokenEndpoint?: string | undefined
  readonly clientId: string
  readonly scope?: string | undefined
  readonly redirectScheme?: string | undefined
}

export interface AndroidManagedConfig {
  readonly aisBaseUrl: string
  readonly lockServerUrl: boolean
  readonly scannerPreset: ScannerDriverKind
  readonly defaultEnvironment?: string | undefined
  readonly defaultRole?: string | undefined
  readonly oidc?: AndroidOidcConfig | undefined
  readonly catalogConfig?: StackCatalogConfig | undefined
  /** Administrator opt-in enabling write effects on unqualified device journal storage. */
  readonly allowUnqualifiedWrites: boolean
  /** Validated pinned Ed25519 trust manifest embedded in MDM/AppConfig or app extra. */
  readonly trustManifest?: StackTrustManifest | undefined
  /** Validation error for an embedded trust manifest; always fails catalog verification closed. */
  readonly trustManifestError?: string | undefined
  readonly source: 'mdm' | 'app-config' | 'defaults'
}

const VALID_SCANNERS: ReadonlySet<string> = new Set([
  'keyboard-wedge',
  'zebra-datawedge',
  'honeywell-intent',
  'camera',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readString(rec: Record<string, unknown>, key: string): string | undefined {
  const val = rec[key]
  if (typeof val !== 'string') {
    return undefined
  }
  const trimmed = val.trim()
  return trimmed !== '' ? trimmed : undefined
}

function readBoolean(rec: Record<string, unknown>, key: string): boolean | undefined {
  const val = rec[key]
  if (typeof val === 'boolean') {
    return val
  }
  if (val === 'true') {
    return true
  }
  if (val === 'false') {
    return false
  }
  return undefined
}

function parseOptionalHttpsUrl(
  raw: string | undefined,
  opts?: ParseAisEndpointOptions,
): string | undefined {
  if (raw === undefined) {
    return undefined
  }
  try {
    return parseAisEndpoint(raw, opts)
  } catch {
    return undefined
  }
}

function parseScannerKind(raw: string | undefined, fallback: ScannerDriverKind): ScannerDriverKind {
  return raw !== undefined && VALID_SCANNERS.has(raw) ? (raw as ScannerDriverKind) : fallback
}

function readNestedOrFlat(
  nested: Record<string, unknown> | undefined,
  rec: Record<string, unknown>,
  nestedKey: string,
  flatKey: string,
): string | undefined {
  return (nested ? readString(nested, nestedKey) : undefined) ?? readString(rec, flatKey)
}

function parseOidcConfig(
  rec: Record<string, unknown>,
  opts?: ParseAisEndpointOptions,
): AndroidOidcConfig | undefined {
  const nested = isPlainRecord(rec.oidc) ? rec.oidc : undefined
  const clientId = readNestedOrFlat(nested, rec, 'clientId', 'oidcClientId')
  if (clientId === undefined) {
    return undefined
  }
  const issuer = parseOptionalHttpsUrl(readNestedOrFlat(nested, rec, 'issuer', 'oidcIssuer'), opts)
  const authorizeEndpoint = parseOptionalHttpsUrl(
    readNestedOrFlat(nested, rec, 'authorizeEndpoint', 'oidcAuthorizeEndpoint'),
    opts,
  )
  const tokenEndpoint = parseOptionalHttpsUrl(
    readNestedOrFlat(nested, rec, 'tokenEndpoint', 'oidcTokenEndpoint'),
    opts,
  )
  const hasEndpoints = authorizeEndpoint !== undefined && tokenEndpoint !== undefined
  if (issuer === undefined && !hasEndpoints) {
    return undefined
  }
  const scope = readNestedOrFlat(nested, rec, 'scope', 'oidcScope')
  const redirectScheme = readNestedOrFlat(nested, rec, 'redirectScheme', 'oidcRedirectScheme')
  return {
    clientId,
    ...(issuer ? { issuer } : {}),
    ...(authorizeEndpoint ? { authorizeEndpoint } : {}),
    ...(tokenEndpoint ? { tokenEndpoint } : {}),
    ...(scope ? { scope } : {}),
    ...(redirectScheme ? { redirectScheme } : {}),
  }
}

function parseCatalogConfig(rec: Record<string, unknown>): StackCatalogConfig | undefined {
  const nested = isPlainRecord(rec.catalogConfig) ? rec.catalogConfig : undefined
  const stackListOrchestration = readNestedOrFlat(
    nested,
    rec,
    'stackListOrchestration',
    'catalogListOrchestration',
  )
  const stackSpecOrchestration = readNestedOrFlat(
    nested,
    rec,
    'stackSpecOrchestration',
    'catalogGetSpecOrchestration',
  )
  const publishOrchestration = readNestedOrFlat(
    nested,
    rec,
    'publishOrchestration',
    'catalogPublishOrchestration',
  )
  const userRolesOrchestration = readNestedOrFlat(
    nested,
    rec,
    'userRolesOrchestration',
    'catalogRolesOrchestration',
  )
  const anyOverride = [
    stackListOrchestration,
    stackSpecOrchestration,
    publishOrchestration,
    userRolesOrchestration,
  ].some((v) => v !== undefined)
  if (!anyOverride) {
    return undefined
  }
  return {
    ...DEFAULT_STACK_CATALOG_CONFIG,
    ...(stackListOrchestration ? { stackListOrchestration } : {}),
    ...(stackSpecOrchestration ? { stackSpecOrchestration } : {}),
    ...(publishOrchestration ? { publishOrchestration } : {}),
    ...(userRolesOrchestration ? { userRolesOrchestration } : {}),
  }
}

function resolveManagedSource(
  hasRawEntries: boolean,
  fallbackSource: AndroidManagedConfig['source'] | undefined,
): AndroidManagedConfig['source'] {
  if (fallbackSource !== undefined) {
    return fallbackSource
  }
  return hasRawEntries ? 'mdm' : 'defaults'
}

function parseTrustManifestFields(
  rec: Record<string, unknown>,
  fallback: Partial<AndroidManagedConfig>,
): Pick<AndroidManagedConfig, 'trustManifest' | 'trustManifestError'> {
  if (Object.hasOwn(rec, 'trustManifest')) {
    const parsed = readAndroidTrustManifest(rec['trustManifest'])
    if (parsed.status === 'ok') {
      return { trustManifest: parsed.manifest }
    }
    if (parsed.status === 'invalid') {
      return { trustManifestError: parsed.error }
    }
  }
  if (fallback.trustManifest !== undefined) {
    const parsed = readAndroidTrustManifest(fallback.trustManifest)
    if (parsed.status === 'ok') {
      return { trustManifest: parsed.manifest }
    }
    if (parsed.status === 'invalid') {
      return { trustManifestError: parsed.error }
    }
  }
  return fallback.trustManifestError !== undefined
    ? { trustManifestError: fallback.trustManifestError }
    : {}
}

function extractOptionalManagedFields(
  rec: Record<string, unknown>,
  fallback: Partial<AndroidManagedConfig>,
  options?: ParseAisEndpointOptions,
): Pick<
  AndroidManagedConfig,
  | 'defaultEnvironment'
  | 'defaultRole'
  | 'oidc'
  | 'catalogConfig'
  | 'trustManifest'
  | 'trustManifestError'
> {
  const defaultEnvironment = readString(rec, 'defaultEnvironment') ?? fallback.defaultEnvironment
  const defaultRole = readString(rec, 'defaultRole') ?? fallback.defaultRole
  const oidc = parseOidcConfig(rec, options) ?? fallback.oidc
  const catalogConfig = parseCatalogConfig(rec) ?? fallback.catalogConfig
  return {
    ...(defaultEnvironment !== undefined ? { defaultEnvironment } : {}),
    ...(defaultRole !== undefined ? { defaultRole } : {}),
    ...(oidc !== undefined ? { oidc } : {}),
    ...(catalogConfig !== undefined ? { catalogConfig } : {}),
    ...parseTrustManifestFields(rec, fallback),
  }
}

/**
 * Pure parser for Android Enterprise Managed Configurations (AppConfig) or Expo `extra` records.
 * Enforces HTTPS endpoints and ignores malformed values cleanly instead of blocking app boot.
 */
export function parseAndroidManagedConfig(
  raw: unknown,
  fallback: Partial<AndroidManagedConfig> = {},
  options?: ParseAisEndpointOptions,
): AndroidManagedConfig {
  const rec = isPlainRecord(raw) ? raw : {}
  const rawUrl = readString(rec, 'aisBaseUrl') ?? readString(rec, 'defaultAisBaseUrl')
  const aisBaseUrl = parseOptionalHttpsUrl(rawUrl, options) ?? fallback.aisBaseUrl ?? ''
  const requestedLock = readBoolean(rec, 'lockServerUrl') ?? fallback.lockServerUrl ?? false
  return {
    aisBaseUrl,
    lockServerUrl: requestedLock && aisBaseUrl !== '',
    scannerPreset: parseScannerKind(
      readString(rec, 'scannerPreset'),
      fallback.scannerPreset ?? 'keyboard-wedge',
    ),
    allowUnqualifiedWrites:
      readBoolean(rec, 'allowUnqualifiedWrites') ?? fallback.allowUnqualifiedWrites ?? false,
    source: resolveManagedSource(Object.keys(rec).length > 0, fallback.source),
    ...extractOptionalManagedFields(rec, fallback, options),
  }
}

interface ManagedConfigNativeModule {
  readonly getConfiguration?: (() => unknown) | undefined
}

function resolveNativeManagedModule(
  explicit: ManagedConfigNativeModule | undefined,
): ManagedConfigNativeModule | undefined {
  if (explicit !== undefined) {
    return explicit
  }
  return (NativeModules as Record<string, ManagedConfigNativeModule | undefined>).E1ManagedConfig
}

function isNonEmptyRecord(value: unknown): value is Record<string, unknown> {
  return isPlainRecord(value) && Object.keys(value).length > 0
}

/**
 * Loads Android MDM `AppConfig` (`ManagedConfigurations`) if pushed by an enterprise MDM
 * (Intune / SOTI MobiControl / Workspace ONE), falling back to explicit defaults / Expo extra.
 */
export async function readAndroidManagedConfig(options?: {
  readonly nativeModule?: ManagedConfigNativeModule | undefined
  readonly appExtra?: unknown
  readonly fallback?: Partial<AndroidManagedConfig> | undefined
  readonly allowInsecureHttp?: boolean | undefined
}): Promise<AndroidManagedConfig> {
  const parseOpts: ParseAisEndpointOptions | undefined = options?.allowInsecureHttp
    ? { allowInsecureHttp: true }
    : undefined
  const extraFallback: Partial<AndroidManagedConfig> = {
    ...options?.fallback,
    source: options?.appExtra !== undefined ? 'app-config' : 'defaults',
  }
  const fromExtra = parseAndroidManagedConfig(options?.appExtra, extraFallback, parseOpts)
  const getConfig = resolveNativeManagedModule(options?.nativeModule)?.getConfiguration
  if (getConfig === undefined) {
    return fromExtra
  }
  try {
    const rawMdm = await getConfig()
    return isNonEmptyRecord(rawMdm)
      ? parseAndroidManagedConfig(rawMdm, { ...fromExtra, source: 'mdm' }, parseOpts)
      : fromExtra
  } catch {
    return fromExtra
  }
}
