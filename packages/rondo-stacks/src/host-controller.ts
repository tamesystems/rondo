import { createFSM } from 'xstate/fsm'

import type { EnterpriseOne } from '@tamesystems/rondo-host'

import {
  createEntitlementSnapshot,
  entitlementDeniedReasonForContext,
  type EntitlementSnapshot,
} from './approval-pep.ts'

import {
  loadJdeStackCatalogWithRoles,
  loadJdeStackSpec,
  loadJdeStackSpecForCatalogEntry,
  loadJdeUserEntitlementsWithRoles,
  type CatalogStackEntry,
  type StackCatalogConfig,
} from './jde-catalog.ts'
import type { StackSpec } from './spec.ts'
import { isNonProductionJdeEnvironment, type VerifyStackEnvelopeOptions } from './spec-signing.ts'

// Framework-agnostic Mode A / Baked Stack Host Controller (`@tamesystems/rondo-stacks/core`).
// Centralizes the shared host lifecycle across Web Classic Page Player, Android Handheld Player,
// Ignition 8.3 Perspective, and Studio baked shells:
// - XState v6 compact FSM for catalog -> loading -> running -> HTTP 444 reauth -> error
// - Centralized Production PD trust policy (`resolveHostTrustPolicy`)
// - Monotonic request epoch invalidating stale replies across rapid opens & 444 expirations
// - Preserves `catalogWarnings` and keeps mounted `StackSession` alive across same-scope reauth
//   while fencing and clearing state when identity/scope changes.
// - Manages host-owned `HostOperatingContext` (branchPlant, authorizedBranches, entitlements).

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

export interface AuthorizedBranchOption {
  /** JDE Branch/Plant code preserving leading zeros (e.g. `'00030'`, `'M30'`). */
  readonly code: string
  readonly label?: string | undefined
}

/** Host-owned operating context distinct from AIS connection credentials. */
export interface HostOperatingContext {
  /** Active JDE Branch/Plant (`MCU`) preserving leading zeros. */
  readonly branchPlant?: string | undefined
  /** Host-authorized branches the operator is allowed to switch between. */
  readonly authorizedBranches?: readonly AuthorizedBranchOption[] | undefined
  /** Employee-derived workflow entitlements (e.g. `['RECEIVING', 'PICK_PACK']`). */
  readonly entitlements?: readonly string[] | undefined
  /** Optional epoch-scoped entitlement snapshot attested by `StackHostController`. */
  readonly entitlementSnapshot?: EntitlementSnapshot | undefined
  /** Optional monotonic scope epoch corresponding to `entitlementSnapshot`. */
  readonly scopeEpoch?: number | undefined
  readonly employeeId?: string | undefined
  readonly workCenter?: string | undefined
}

/** Alias for `HostOperatingContext` matching host-owned employee/branch session context terminology. */
export type HostSessionContext = HostOperatingContext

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
        SESSION_EXPIRED_444: { target: 'reauthRequired' },
        FAIL: { target: 'error' },
      },
    },
    loadingCatalog: {
      on: {
        LOAD_CATALOG: { target: 'loadingCatalog' },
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
        LOAD_CATALOG: { target: 'loadingCatalog' },
        OPEN_STACK: { target: 'loadingSpec' },
        SPEC_LOADED: { target: 'runningSpec' },
        BACK_TO_CATALOG: { target: 'catalogReady' },
        SESSION_EXPIRED_444: { target: 'reauthRequired' },
        FAIL: { target: 'error' },
      },
    },
    runningSpec: {
      on: {
        LOAD_CATALOG: { target: 'loadingCatalog' },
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
        SESSION_EXPIRED_444: { target: 'reauthRequired' },
      },
    },
  },
})

export type StackHostFsmSnapshot = ReturnType<typeof stackHostFSM.getInitialSnapshot>

export function stackHostPhaseOf(snapshot: StackHostFsmSnapshot): StackHostPhase {
  return snapshot.value as StackHostPhase
}

/**
 * Resolves the effective envelope verification policy for a host runtime.
 * Ed25519 signature verification is always required except in explicitly named DV/PY
 * environments (`JDV*`, `JPY*`, `DV*`, `PY*`), where `options.requireSignature` applies.
 * Empty or unknown environments are treated as production and fail closed.
 */
export function resolveHostTrustPolicy(
  environment: string | undefined,
  options?: VerifyStackEnvelopeOptions,
): VerifyStackEnvelopeOptions {
  const cleanEnv = (options?.environment ?? environment)?.trim() ?? ''
  const nonProduction = isNonProductionJdeEnvironment(cleanEnv)
  return {
    ...options,
    ...(cleanEnv !== '' ? { environment: cleanEnv } : {}),
    requireSignature: nonProduction ? options?.requireSignature : true,
  }
}

/**
 * Checks whether an operator's host-owned `entitlements` satisfy a Stack's `requiredEntitlements`.
 * Fail-closed: if `requiredEntitlements` is non-empty and the operator lacks a matching entitlement,
 * returns `false`.
 */
export function isStackEntitled(
  requiredEntitlements: readonly string[] | undefined,
  operatingContext: HostOperatingContext | undefined,
): boolean {
  const required = (requiredEntitlements ?? [])
    .map((entry) => entry.trim().toUpperCase())
    .filter((entry) => entry !== '')
  if (required.length === 0) {
    return true
  }
  const granted = new Set(
    (operatingContext?.entitlements ?? [])
      .map((entry) => entry.trim().toUpperCase())
      .filter((entry) => entry !== '' && entry !== '*ALL'),
  )
  return required.some((entry) => granted.has(entry))
}

function sameStringList(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  const left = a ?? []
  const right = b ?? []
  return left.length === right.length && left.every((val, idx) => val === right[idx])
}

function sameAuthorizedBranches(
  a: readonly AuthorizedBranchOption[] | undefined,
  b: readonly AuthorizedBranchOption[] | undefined,
): boolean {
  const left = a ?? []
  const right = b ?? []
  return (
    left.length === right.length &&
    left.every((item, idx) => item.code === right[idx]?.code && item.label === right[idx]?.label)
  )
}

function sameEntitlementSnapshot(
  a: EntitlementSnapshot | undefined,
  b: EntitlementSnapshot | undefined,
): boolean {
  if (a === undefined && b === undefined) {
    return true
  }
  if (a === undefined || b === undefined) {
    return false
  }
  return (
    a.epoch === b.epoch &&
    a.identityKey === b.identityKey &&
    sameStringList(a.entitlements, b.entitlements)
  )
}

/** Structural equality comparison for two `HostOperatingContext` snapshots. */
export function sameOperatingContext(a: HostOperatingContext, b: HostOperatingContext): boolean {
  return (
    (a.branchPlant?.trim() || undefined) === (b.branchPlant?.trim() || undefined) &&
    a.employeeId === b.employeeId &&
    a.workCenter === b.workCenter &&
    a.scopeEpoch === b.scopeEpoch &&
    sameStringList(a.entitlements, b.entitlements) &&
    sameEntitlementSnapshot(a.entitlementSnapshot, b.entitlementSnapshot) &&
    sameAuthorizedBranches(a.authorizedBranches, b.authorizedBranches)
  )
}

function isHostStateEntitled(
  requiredEntitlements: readonly string[] | undefined,
  state: HostControllerState,
): boolean {
  return (
    entitlementDeniedReasonForContext(
      requiredEntitlements,
      {
        ...state.operatingContext,
        ...(state.entitlementSnapshot !== undefined
          ? { entitlementSnapshot: state.entitlementSnapshot, scopeEpoch: state.scopeEpoch }
          : {}),
      },
      state.e1.user,
    ) === undefined
  )
}

function normalizeHostIdentity(e1: EnterpriseOne): string {
  return `${e1.user.userId.trim().toLowerCase()}|${(e1.user.environment ?? '').trim().toLowerCase()}`
}

export interface StackHostSnapshot {
  readonly phase: StackHostPhase
  readonly mode: 'baked' | 'catalog'
  readonly catalog: readonly CatalogStackEntry[]
  readonly catalogWarnings: readonly string[]
  readonly activeEntry: CatalogStackEntry | undefined
  readonly activeSpec: StackSpec | undefined
  readonly operatingContext: HostOperatingContext
  /** Epoch-scoped operator entitlement snapshot invalidated on identity/scope transitions (GC-10.3). */
  readonly entitlementSnapshot?: EntitlementSnapshot | undefined
  /** Monotonic counter incremented when identity or branchPlant scope changes. */
  readonly scopeEpoch: number
  readonly error: string | undefined
  readonly reauthMessage: string | undefined
}

export interface StackHostControllerOptions {
  readonly mode: 'baked' | 'catalog'
  readonly enterpriseOne: EnterpriseOne
  readonly bakedSpec?: StackSpec | undefined
  readonly catalogConfig?: StackCatalogConfig | undefined
  readonly verifyOptions?: VerifyStackEnvelopeOptions | undefined
  readonly operatingContext?: HostOperatingContext | undefined
  readonly onChange?: (() => void) | undefined
}

export interface StackHostController {
  getSnapshot(): StackHostSnapshot
  loadCatalog(): Promise<readonly CatalogStackEntry[]>
  openStack(stackIdOrEntry: string | CatalogStackEntry): Promise<StackSpec | undefined>
  backToCatalog(): void
  notifySessionExpired(message?: string): void
  completeReauth(
    nextEnterpriseOne?: EnterpriseOne,
    nextOperatingContext?: HostOperatingContext,
  ): void
  setOperatingContext(next: HostOperatingContext): void
  switchBranchPlant(branchPlant: string): boolean
  dispose(): void
}

interface HostControllerState {
  e1: EnterpriseOne
  fsm: StackHostFsmSnapshot
  catalog: readonly CatalogStackEntry[]
  catalogWarnings: readonly string[]
  activeEntry: CatalogStackEntry | undefined
  activeSpec: StackSpec | undefined
  operatingContext: HostOperatingContext
  entitlementSnapshot: EntitlementSnapshot | undefined
  scopeEpoch: number
  error: string | undefined
  reauthMessage: string | undefined
  requestEpoch: number
  disposed: boolean
}

function transitionHost(state: HostControllerState, event: StackHostEvent): void {
  state.fsm = stackHostFSM.transition(state.fsm, event)[0]
}

function resolveOpenTarget(
  catalog: readonly CatalogStackEntry[],
  stackIdOrEntry: string | CatalogStackEntry,
): { readonly entry: CatalogStackEntry | undefined; readonly moKey: string } {
  const entry =
    typeof stackIdOrEntry === 'string'
      ? catalog.find((item) => item.id === stackIdOrEntry)
      : stackIdOrEntry
  const moKey = entry?.mediaObjectKey ?? (typeof stackIdOrEntry === 'string' ? stackIdOrEntry : '')
  return { entry, moKey }
}

async function runHostOpenStack(
  state: HostControllerState,
  options: StackHostControllerOptions,
  stackIdOrEntry: string | CatalogStackEntry,
  notify: () => void,
): Promise<StackSpec | undefined> {
  const epoch = ++state.requestEpoch
  const { entry, moKey } = resolveOpenTarget(state.catalog, stackIdOrEntry)
  if (moKey.trim() === '') {
    state.error = 'Stack identifier is required.'
    transitionHost(state, { type: 'FAIL' })
    notify()
    return undefined
  }
  state.error = undefined
  state.activeEntry = entry
  transitionHost(state, { type: 'OPEN_STACK' })
  notify()
  try {
    const trustPolicy = resolveHostTrustPolicy(state.e1.user.environment, options.verifyOptions)
    const spec =
      entry !== undefined
        ? await loadJdeStackSpecForCatalogEntry(
            state.e1.client,
            entry,
            options.catalogConfig,
            trustPolicy,
          )
        : await loadJdeStackSpec(state.e1.client, moKey, options.catalogConfig, trustPolicy)
    if (state.disposed || epoch !== state.requestEpoch) {
      return undefined
    }
    if (!isHostStateEntitled(spec.meta.requiredEntitlements, state)) {
      state.error = `Access denied for "${spec.meta.title}": requires workflow entitlement (${spec.meta.requiredEntitlements?.join(', ') ?? ''}).`
      state.activeSpec = undefined
      transitionHost(state, { type: 'FAIL' })
      notify()
      return undefined
    }
    state.activeSpec = spec
    transitionHost(state, { type: 'SPEC_LOADED' })
    notify()
    return spec
  } catch (caught: unknown) {
    if (state.disposed || epoch !== state.requestEpoch) {
      return undefined
    }
    state.error = caught instanceof Error ? caught.message : String(caught)
    transitionHost(state, { type: 'FAIL' })
    notify()
    return undefined
  }
}

function applyReauthOperatingContext(
  state: HostControllerState,
  nextId: string,
  authorityChanged: boolean,
  nextOperatingContext: HostOperatingContext | undefined,
): void {
  if (nextOperatingContext !== undefined) {
    const branchChanged =
      (nextOperatingContext.branchPlant ?? '').trim() !==
      (state.operatingContext.branchPlant ?? '').trim()
    const entitlementsChanged = !sameStringList(
      nextOperatingContext.entitlements,
      state.operatingContext.entitlements,
    )
    const needsEpochBump = authorityChanged || branchChanged || entitlementsChanged
    const nextEpoch = needsEpochBump ? state.scopeEpoch + 1 : state.scopeEpoch
    if (needsEpochBump && !authorityChanged) {
      state.scopeEpoch = nextEpoch
    }
    state.operatingContext = nextOperatingContext
    state.entitlementSnapshot =
      nextOperatingContext.entitlements !== undefined
        ? createEntitlementSnapshot({
            epoch: nextEpoch,
            identityKey: nextId,
            entitlements: nextOperatingContext.entitlements,
          })
        : undefined
    return
  }
  if (authorityChanged) {
    // GC-10.3: atomically clear prior operator's entitlements on identity/role change; preserve host branch allowlist.
    state.operatingContext = {
      ...state.operatingContext,
      entitlements: undefined,
    }
    state.entitlementSnapshot = undefined
  }
}

function normalizeHostRoleKey(e1: EnterpriseOne): string {
  const primary = (e1.user.role ?? '').trim().toUpperCase()
  const extra =
    e1.user.roles === undefined
      ? '__unset__'
      : [...e1.user.roles]
          .map((r) => r.trim().toUpperCase())
          .filter((r) => r !== '')
          .sort()
          .join(',')
  return `${primary}\0${extra}`
}

function applyCompleteReauth(
  state: HostControllerState,
  mode: 'baked' | 'catalog',
  nextEnterpriseOne?: EnterpriseOne,
  nextOperatingContext?: HostOperatingContext,
): void {
  const prevId = normalizeHostIdentity(state.e1)
  const prevRole = normalizeHostRoleKey(state.e1)
  const nextId = nextEnterpriseOne !== undefined ? normalizeHostIdentity(nextEnterpriseOne) : prevId
  const nextRole =
    nextEnterpriseOne !== undefined ? normalizeHostRoleKey(nextEnterpriseOne) : prevRole
  const identityChanged = nextId !== prevId
  const roleChanged = nextRole !== prevRole
  const authorityChanged = identityChanged || roleChanged
  if (nextEnterpriseOne !== undefined) {
    state.e1 = nextEnterpriseOne
  }
  applyReauthOperatingContext(state, nextId, authorityChanged, nextOperatingContext)
  state.reauthMessage = undefined
  state.error = undefined
  if (authorityChanged) {
    state.requestEpoch += 1
    state.scopeEpoch += 1
    if (identityChanged) {
      state.catalog = []
      state.catalogWarnings = []
      state.activeEntry = undefined
      if (mode === 'catalog') {
        state.activeSpec = undefined
        transitionHost(state, { type: 'BACK_TO_CATALOG' })
        return
      }
    }
  }
  transitionHost(
    state,
    state.activeSpec !== undefined ? { type: 'REAUTH_COMPLETE' } : { type: 'BACK_TO_CATALOG' },
  )
}

async function hydrateHostCatalogEntitlements(
  state: HostControllerState,
  options: StackHostControllerOptions,
  epoch: number,
): Promise<boolean> {
  if (state.operatingContext.entitlements !== undefined) {
    return true
  }
  const sourced = await loadJdeUserEntitlementsWithRoles(state.e1.client, state.e1.user.userId, {
    config: options.catalogConfig,
    fallbackRole: state.e1.user.role,
    explicitRoles: state.e1.user.roles,
    includeF00950: true,
  })
  if (state.disposed || epoch !== state.requestEpoch) {
    return false
  }
  if (sourced.length > 0) {
    const snapshot = createEntitlementSnapshot({
      epoch: state.scopeEpoch,
      identityKey: normalizeHostIdentity(state.e1),
      entitlements: sourced,
    })
    state.entitlementSnapshot = snapshot
    state.operatingContext = { ...state.operatingContext, entitlements: snapshot.entitlements }
  }
  return true
}

async function runHostLoadCatalog(
  state: HostControllerState,
  options: StackHostControllerOptions,
  notify: () => void,
): Promise<readonly CatalogStackEntry[]> {
  const epoch = ++state.requestEpoch
  state.error = undefined
  transitionHost(state, { type: 'LOAD_CATALOG' })
  notify()
  try {
    const loaded = await loadJdeStackCatalogWithRoles(
      state.e1.client,
      state.e1.user.userId,
      options.catalogConfig,
      state.e1.user.role,
      state.e1.user.roles,
    )
    if (state.disposed || epoch !== state.requestEpoch) {
      return state.catalog
    }
    if (!(await hydrateHostCatalogEntitlements(state, options, epoch))) {
      return state.catalog
    }
    state.catalog = loaded.stacks
    state.catalogWarnings = loaded.warnings
    transitionHost(state, { type: 'CATALOG_LOADED' })
    notify()
    return state.catalog
  } catch (caught: unknown) {
    if (state.disposed || epoch !== state.requestEpoch) {
      return state.catalog
    }
    state.error = caught instanceof Error ? caught.message : String(caught)
    transitionHost(state, { type: 'FAIL' })
    notify()
    return state.catalog
  }
}

/**
 * Creates a framework-agnostic Mode A / Baked Stack host lifecycle controller backed by
 * `xstate/fsm`, centralized Production trust policy, HTTP 444 re-auth state preservation,
 * and host-owned `HostOperatingContext` + employee workflow entitlements.
 */
export function createStackHostController(
  options: StackHostControllerOptions,
): StackHostController {
  const state: HostControllerState = {
    e1: options.enterpriseOne,
    fsm: stackHostFSM.getInitialSnapshot(),
    catalog: [],
    catalogWarnings: [],
    activeEntry: undefined,
    activeSpec: options.mode === 'baked' ? options.bakedSpec : undefined,
    operatingContext: options.operatingContext ?? {},
    entitlementSnapshot:
      options.operatingContext?.entitlements !== undefined
        ? createEntitlementSnapshot({
            epoch: 1,
            identityKey: normalizeHostIdentity(options.enterpriseOne),
            entitlements: options.operatingContext.entitlements,
          })
        : undefined,
    scopeEpoch: 1,
    error: undefined,
    reauthMessage: undefined,
    requestEpoch: 0,
    disposed: false,
  }

  if (options.mode === 'baked' && state.activeSpec !== undefined) {
    if (!isHostStateEntitled(state.activeSpec.meta.requiredEntitlements, state)) {
      state.error = `Access denied for "${state.activeSpec.meta.title}": requires workflow entitlement (${state.activeSpec.meta.requiredEntitlements?.join(', ') ?? ''}).`
      state.activeSpec = undefined
      transitionHost(state, { type: 'FAIL' })
    } else {
      transitionHost(state, { type: 'SPEC_LOADED' })
    }
  }

  const notify = (): void => {
    if (!state.disposed) {
      options.onChange?.()
    }
  }

  return {
    getSnapshot(): StackHostSnapshot {
      return {
        phase: stackHostPhaseOf(state.fsm),
        mode: options.mode,
        catalog: state.catalog,
        catalogWarnings: state.catalogWarnings,
        activeEntry: state.activeEntry,
        activeSpec: state.activeSpec,
        operatingContext:
          state.entitlementSnapshot !== undefined || state.scopeEpoch > 1
            ? {
                ...state.operatingContext,
                scopeEpoch: state.scopeEpoch,
                ...(state.entitlementSnapshot !== undefined
                  ? { entitlementSnapshot: state.entitlementSnapshot }
                  : {}),
              }
            : state.operatingContext,
        ...(state.entitlementSnapshot !== undefined
          ? { entitlementSnapshot: state.entitlementSnapshot }
          : {}),
        scopeEpoch: state.scopeEpoch,
        error: state.error,
        reauthMessage: state.reauthMessage,
      }
    },

    loadCatalog(): Promise<readonly CatalogStackEntry[]> {
      return runHostLoadCatalog(state, options, notify)
    },

    openStack(stackIdOrEntry: string | CatalogStackEntry): Promise<StackSpec | undefined> {
      return runHostOpenStack(state, options, stackIdOrEntry, notify)
    },

    backToCatalog(): void {
      state.requestEpoch += 1
      state.error = undefined
      state.activeEntry = undefined
      state.activeSpec = undefined
      transitionHost(state, { type: 'BACK_TO_CATALOG' })
      notify()
    },

    notifySessionExpired(message?: string): void {
      state.requestEpoch += 1
      state.reauthMessage = message ?? 'Your JD Edwards session expired. Sign in again to continue.'
      transitionHost(state, { type: 'SESSION_EXPIRED_444' })
      notify()
    },

    completeReauth(
      nextEnterpriseOne?: EnterpriseOne,
      nextOperatingContext?: HostOperatingContext,
    ): void {
      applyCompleteReauth(state, options.mode, nextEnterpriseOne, nextOperatingContext)
      notify()
    },

    setOperatingContext(next: HostOperatingContext): void {
      const branchChanged =
        (next.branchPlant ?? '').trim() !== (state.operatingContext.branchPlant ?? '').trim()
      const entitlementsChanged = !sameStringList(
        next.entitlements,
        state.operatingContext.entitlements,
      )
      state.operatingContext = next
      if (branchChanged || entitlementsChanged) {
        state.scopeEpoch += 1
      }
      state.entitlementSnapshot =
        next.entitlements !== undefined
          ? createEntitlementSnapshot({
              epoch: state.scopeEpoch,
              identityKey: normalizeHostIdentity(state.e1),
              entitlements: next.entitlements,
            })
          : undefined
      notify()
    },

    switchBranchPlant(branchPlant: string): boolean {
      const clean = branchPlant.trim()
      if (clean === '') {
        return false
      }
      const allowed = state.operatingContext.authorizedBranches
      if (
        allowed !== undefined &&
        allowed.length > 0 &&
        !allowed.some((b) => b.code.trim() === clean)
      ) {
        return false
      }
      if ((state.operatingContext.branchPlant ?? '').trim() !== clean) {
        state.operatingContext = { ...state.operatingContext, branchPlant: clean }
        state.scopeEpoch += 1
        if (state.entitlementSnapshot !== undefined) {
          state.entitlementSnapshot = createEntitlementSnapshot({
            epoch: state.scopeEpoch,
            identityKey: normalizeHostIdentity(state.e1),
            entitlements: state.entitlementSnapshot.entitlements,
          })
        }
        notify()
      }
      return true
    },

    dispose(): void {
      state.disposed = true
      state.requestEpoch += 1
    },
  }
}
