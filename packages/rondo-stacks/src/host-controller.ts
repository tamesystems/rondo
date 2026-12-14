import { createFSM } from 'xstate/fsm'

import type { EnterpriseOne } from '@tamesystems/rondo-host'

import {
  loadJdeStackCatalog,
  loadJdeStackSpec,
  type CatalogStackEntry,
  type StackCatalogConfig,
} from './jde-catalog.ts'
import type { StackSpec } from './spec.ts'
import { isProductionJdeEnvironment, type VerifyStackEnvelopeOptions } from './spec-signing.ts'

// Framework-agnostic Mode A / Baked Stack Host Controller (`@tamesystems/rondo-stacks/core`).
// Centralizes the shared host lifecycle across Web Classic Page Player, Android Handheld Player,
// Ignition 8.3 Perspective, and Studio baked shells:
// - XState v6 compact FSM for catalog -> loading -> running -> HTTP 444 reauth -> error
// - Centralized Production PD trust policy (`resolveHostTrustPolicy`)
// - Monotonic request epoch preventing stale catalog/spec replies from overwriting newer state
// - Preserves `activeSpec` across HTTP 444 re-auth so `StackSession` never unmounts mid-form.

export type StackHostPhase =
  | 'idle'
  | 'loadingCatalog'
  | 'catalogReady'
  | 'loadingSpec'
  | 'runningSpec'
  | 'reauthRequired'
  | 'error'

export type StackHostEvent =
  | { readonly type: 'LOAD_CATALOG' }
  | { readonly type: 'CATALOG_LOADED' }
  | { readonly type: 'OPEN_STACK' }
  | { readonly type: 'SPEC_LOADED' }
  | { readonly type: 'BACK_TO_CATALOG' }
  | { readonly type: 'SESSION_EXPIRED_444' }
  | { readonly type: 'REAUTH_COMPLETE' }
  | { readonly type: 'FAIL' }

export const stackHostFSM = createFSM<Record<string, never>, StackHostEvent>({
  id: 'stackHostLifecycle',
  initial: 'idle',
  context: {},
  states: {
    idle: {
      on: {
        LOAD_CATALOG: { target: 'loadingCatalog' },
        OPEN_STACK: { target: 'loadingSpec' },
        SPEC_LOADED: { target: 'runningSpec' },
        FAIL: { target: 'error' },
      },
    },
    loadingCatalog: {
      on: {
        CATALOG_LOADED: { target: 'catalogReady' },
        OPEN_STACK: { target: 'loadingSpec' },
        SESSION_EXPIRED_444: { target: 'reauthRequired' },
        FAIL: { target: 'error' },
      },
    },
    catalogReady: {
      on: {
        LOAD_CATALOG: { target: 'loadingCatalog' },
        OPEN_STACK: { target: 'loadingSpec' },
        SESSION_EXPIRED_444: { target: 'reauthRequired' },
        FAIL: { target: 'error' },
      },
    },
    loadingSpec: {
      on: {
        SPEC_LOADED: { target: 'runningSpec' },
        BACK_TO_CATALOG: { target: 'catalogReady' },
        SESSION_EXPIRED_444: { target: 'reauthRequired' },
        FAIL: { target: 'error' },
      },
    },
    runningSpec: {
      on: {
        OPEN_STACK: { target: 'loadingSpec' },
        BACK_TO_CATALOG: { target: 'catalogReady' },
        SESSION_EXPIRED_444: { target: 'reauthRequired' },
        FAIL: { target: 'error' },
      },
    },
    reauthRequired: {
      on: {
        REAUTH_COMPLETE: { target: 'runningSpec' },
        LOAD_CATALOG: { target: 'loadingCatalog' },
        BACK_TO_CATALOG: { target: 'catalogReady' },
        FAIL: { target: 'error' },
      },
    },
    error: {
      on: {
        LOAD_CATALOG: { target: 'loadingCatalog' },
        OPEN_STACK: { target: 'loadingSpec' },
        BACK_TO_CATALOG: { target: 'catalogReady' },
      },
    },
  },
})

export type StackHostFsmSnapshot = ReturnType<typeof stackHostFSM.getInitialSnapshot>

export function stackHostPhaseOf(snapshot: StackHostFsmSnapshot): StackHostPhase {
  return snapshot.value as StackHostPhase
}

function hasPinnedPublicKeys(options: VerifyStackEnvelopeOptions | undefined): boolean {
  return options?.publicKeys !== undefined && Object.keys(options.publicKeys).length > 0
}

/**
 * Resolves the effective envelope verification policy for a host runtime.
 * In Production JDE environments (`PD*`, `JPD*`, `PROD`, `PRODUCTION`), legacy HMAC-SHA256
 * envelopes are always rejected (`allowLegacyHmac: false`) and Ed25519 signature verification
 * is enforced whenever pinned `publicKeys` are configured.
 */
export function resolveHostTrustPolicy(
  environment: string | undefined,
  options?: VerifyStackEnvelopeOptions,
): VerifyStackEnvelopeOptions {
  const cleanEnv = (options?.environment ?? environment)?.trim() ?? ''
  const isProd = isProductionJdeEnvironment(cleanEnv)
  const requireSig =
    options?.requireSignature ?? (isProd && hasPinnedPublicKeys(options) ? true : undefined)
  return {
    ...options,
    ...(cleanEnv !== '' ? { environment: cleanEnv } : {}),
    allowLegacyHmac: isProd ? false : options?.allowLegacyHmac,
    requireSignature: requireSig,
  }
}

export interface StackHostSnapshot {
  readonly phase: StackHostPhase
  readonly mode: 'baked' | 'catalog'
  readonly catalog: readonly CatalogStackEntry[]
  readonly activeEntry: CatalogStackEntry | undefined
  readonly activeSpec: StackSpec | undefined
  readonly error: string | undefined
  readonly reauthMessage: string | undefined
}

export interface StackHostControllerOptions {
  readonly mode: 'baked' | 'catalog'
  readonly enterpriseOne: EnterpriseOne
  readonly bakedSpec?: StackSpec | undefined
  readonly catalogConfig?: StackCatalogConfig | undefined
  readonly verifyOptions?: VerifyStackEnvelopeOptions | undefined
  readonly onChange?: (() => void) | undefined
}

export interface StackHostController {
  getSnapshot(): StackHostSnapshot
  loadCatalog(): Promise<readonly CatalogStackEntry[]>
  openStack(stackIdOrEntry: string | CatalogStackEntry): Promise<StackSpec | undefined>
  backToCatalog(): void
  notifySessionExpired(message?: string): void
  completeReauth(nextEnterpriseOne?: EnterpriseOne): void
  dispose(): void
}

/**
 * Creates a framework-agnostic Mode A / Baked Stack host lifecycle controller backed by
 * `xstate/fsm`, centralized Production trust policy, and HTTP 444 re-auth state preservation.
 */
export function createStackHostController(
  options: StackHostControllerOptions,
): StackHostController {
  let e1 = options.enterpriseOne
  let fsm: StackHostFsmSnapshot = stackHostFSM.getInitialSnapshot()
  let catalog: readonly CatalogStackEntry[] = []
  let activeEntry: CatalogStackEntry | undefined
  let activeSpec: StackSpec | undefined = options.mode === 'baked' ? options.bakedSpec : undefined
  let error: string | undefined
  let reauthMessage: string | undefined
  let requestEpoch = 0
  let disposed = false

  if (options.mode === 'baked' && activeSpec !== undefined) {
    fsm = stackHostFSM.transition(fsm, { type: 'SPEC_LOADED' })[0]
  }

  const notify = (): void => {
    if (!disposed) {
      options.onChange?.()
    }
  }

  const transition = (event: StackHostEvent): void => {
    fsm = stackHostFSM.transition(fsm, event)[0]
  }

  const effectiveVerifyOptions = (): VerifyStackEnvelopeOptions =>
    resolveHostTrustPolicy(e1.user.environment, options.verifyOptions)

  return {
    getSnapshot(): StackHostSnapshot {
      return {
        phase: stackHostPhaseOf(fsm),
        mode: options.mode,
        catalog,
        activeEntry,
        activeSpec,
        error,
        reauthMessage,
      }
    },

    async loadCatalog(): Promise<readonly CatalogStackEntry[]> {
      const epoch = ++requestEpoch
      error = undefined
      transition({ type: 'LOAD_CATALOG' })
      notify()
      try {
        const loaded = await loadJdeStackCatalog(
          e1.client,
          e1.user.userId,
          options.catalogConfig,
          e1.user.role,
        )
        if (disposed || epoch !== requestEpoch) {
          return catalog
        }
        catalog = loaded.stacks
        transition({ type: 'CATALOG_LOADED' })
        notify()
        return catalog
      } catch (caught: unknown) {
        if (disposed || epoch !== requestEpoch) {
          return catalog
        }
        error = caught instanceof Error ? caught.message : String(caught)
        transition({ type: 'FAIL' })
        notify()
        return catalog
      }
    },

    async openStack(stackIdOrEntry: string | CatalogStackEntry): Promise<StackSpec | undefined> {
      const epoch = ++requestEpoch
      const entry =
        typeof stackIdOrEntry === 'string'
          ? catalog.find((item) => item.id === stackIdOrEntry)
          : stackIdOrEntry
      const moKey =
        entry?.mediaObjectKey ?? (typeof stackIdOrEntry === 'string' ? stackIdOrEntry : '')
      if (moKey.trim() === '') {
        error = 'Stack identifier is required.'
        transition({ type: 'FAIL' })
        notify()
        return undefined
      }
      error = undefined
      activeEntry = entry
      transition({ type: 'OPEN_STACK' })
      notify()
      try {
        const spec = await loadJdeStackSpec(
          e1.client,
          moKey,
          options.catalogConfig,
          effectiveVerifyOptions(),
        )
        if (disposed || epoch !== requestEpoch) {
          return undefined
        }
        activeSpec = spec
        transition({ type: 'SPEC_LOADED' })
        notify()
        return spec
      } catch (caught: unknown) {
        if (disposed || epoch !== requestEpoch) {
          return undefined
        }
        error = caught instanceof Error ? caught.message : String(caught)
        transition({ type: 'FAIL' })
        notify()
        return undefined
      }
    },

    backToCatalog(): void {
      requestEpoch += 1
      error = undefined
      activeEntry = undefined
      activeSpec = undefined
      transition({ type: 'BACK_TO_CATALOG' })
      notify()
    },

    notifySessionExpired(message?: string): void {
      reauthMessage = message ?? 'Your JD Edwards session expired. Sign in again to continue.'
      transition({ type: 'SESSION_EXPIRED_444' })
      notify()
    },

    completeReauth(nextEnterpriseOne?: EnterpriseOne): void {
      if (nextEnterpriseOne !== undefined) {
        e1 = nextEnterpriseOne
      }
      reauthMessage = undefined
      error = undefined
      if (activeSpec !== undefined) {
        transition({ type: 'REAUTH_COMPLETE' })
      } else {
        transition({ type: 'BACK_TO_CATALOG' })
      }
      notify()
    },

    dispose(): void {
      disposed = true
      requestEpoch += 1
    },
  }
}
