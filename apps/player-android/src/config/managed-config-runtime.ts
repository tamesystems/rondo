import { NativeModules } from 'react-native'

import type { ParseAisEndpointOptions } from '@tamesystems/rondo-host'

import { parseAndroidManagedConfig, type AndroidManagedConfig } from './mdm-config.ts'

interface ManagedConfigNativeModule {
  readonly getConfiguration?: (() => unknown) | undefined
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonEmptyRecord(value: unknown): value is Record<string, unknown> {
  return isPlainRecord(value) && Object.keys(value).length > 0
}

function resolveNativeManagedModule(
  explicit: ManagedConfigNativeModule | undefined,
): ManagedConfigNativeModule | undefined {
  if (explicit !== undefined) {
    return explicit
  }
  return (NativeModules as Record<string, ManagedConfigNativeModule | undefined>).E1ManagedConfig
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
