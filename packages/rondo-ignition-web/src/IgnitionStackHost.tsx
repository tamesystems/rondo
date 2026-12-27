import { css, type Handle, type RemixNode } from 'remix/component'

import {
  AisAuthError,
  createIgnitionGatewayClient,
  wrapOrchestrationClient,
  type EnterpriseUser,
  type IgnitionGatewayEnterpriseOne,
} from '@tamesystems/rondo-host'
import {
  createStackHostController,
  DEFAULT_STACK_CATALOG_CONFIG,
  parseStackSpec,
  resolveStackTargets,
  StackRenderer,
  type ActivityLogEntry,
  type CatalogStackEntry,
  type HostOperatingContext,
  type StackHostController,
  type StackRuntimeEnv,
  type StackSpec,
  type VerifyStackEnvelopeOptions,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  color,
  darkThemeScope,
  hmiDensityScope,
  ModalDialog,
  requestRender,
  SelectField,
  StateScreen,
  TextField,
  typeScale,
} from '@tamesystems/rondo-ui'

import type { StationFenceLease } from './gateway-cps-coordinator.ts'
import {
  createIgnitionRuntimeEnv,
  createPerspectiveTagBridge,
  loadIgnitionTrustConfig,
  type IgnitionRuntimeEnv,
  type PerspectiveTagBridge,
  type PerspectiveTagInputMap,
  type PerspectiveTagWriteHandler,
} from './runtime-env.ts'

export type IgnitionComponentEventName =
  | 'onMutationSuccess'
  | 'onMutationFailure'
  | 'onMutationUnconfirmed'
  | 'onCardChanged'

export type IgnitionEventEmitter = (
  eventName: IgnitionComponentEventName,
  payload: Readonly<Record<string, unknown>>,
) => void

export interface E1StackPlayerProps {
  /** `'baked'` pins a validated StackSpec JSON; `'catalog'` lets operators choose from Mode A specs. */
  readonly mode?: 'baked' | 'catalog' | undefined
  readonly stackId?: string | undefined
  readonly bakedSpec?: StackSpec | string | undefined
  readonly catalogSpecs?: readonly StackSpec[] | undefined
  readonly viewport?: 'desktop' | 'handheld' | 'hmi' | undefined
  /** Perspective `session.props.theme` (e.g. `'light'`, `'dark'`, `'dark-cool'`). */
  readonly theme?: string | undefined
  readonly connectionProfile?: string | undefined
  readonly stationKey?: string | undefined
  readonly basePath?: string | undefined
  readonly csrfToken?: string | (() => string | undefined) | undefined
  /** Gateway-minted Perspective session token binding HTTP station fences to the active Perspective WebSocket session. */
  readonly perspectiveSessionToken?: string | (() => string | undefined) | undefined
  readonly user?: EnterpriseUser | undefined
  readonly roles?: readonly string[] | undefined
  readonly gatewayConnected?: boolean | undefined
  /** Live Perspective tag bindings mapped by logical key declared in `StackSpec.tags`. */
  readonly tagInputs?: PerspectiveTagInputMap | undefined
  /** Callback wired to Ignition's `ComponentModelDelegate` for `writeTag` actions; resolves with the Gateway result. */
  readonly onWriteTag?: PerspectiveTagWriteHandler | undefined
  /** Optional custom `fetch` implementation for tests or mock Gateway harnesses. */
  readonly fetch?: typeof fetch | undefined
  /** Optional pre-constructed `EnterpriseOne` client override (primarily for tests). */
  readonly enterpriseOne?: IgnitionGatewayEnterpriseOne | undefined
  /** Optional signature verification policy applied when loading Mode A catalog specs. */
  readonly verifyOptions?: VerifyStackEnvelopeOptions | undefined
  /** Optional host-owned operating context (branchPlant, authorizedBranches, entitlements). */
  readonly operatingContext?: HostOperatingContext | undefined
  /** Optional server-verified Gateway tag snapshot & heartbeat guard evaluated before mutations. */
  readonly snapshotGuardInput?:
    | (() => Parameters<PerspectiveTagBridge['verifySnapshot']>[0] | undefined)
    | undefined
  /** Notified whenever the HMI acquires or refreshes the Gateway-authoritative station fence generation. */
  readonly onStationFenceAcquired?: ((generation: number) => void) | undefined
  /** Registers an async Gateway station fence acquisition callback for sibling Perspective tag writes. */
  readonly registerAcquireStationFence?:
    | ((acquire: () => Promise<number | undefined>) => void)
    | undefined
  /** Registers a callback that clears any cached Gateway station fence generation after revocation. */
  readonly registerClearStationFence?: ((clear: () => void) => void) | undefined
}

export interface IgnitionStackHostProps {
  readonly playerProps: E1StackPlayerProps
  readonly emitEvent?: IgnitionEventEmitter | undefined
}

interface ReauthState {
  open: boolean
  username: string
  password: string
  environment: string
  busy: boolean
  error: string | undefined
}

function isDarkPerspectiveTheme(theme: string | undefined): boolean {
  return theme !== undefined && theme.trim().toLowerCase().includes('dark')
}

function resolveBakedSpec(raw: StackSpec | string | undefined): {
  readonly spec?: StackSpec | undefined
  readonly error?: string | undefined
} {
  if (raw === undefined) {
    return {}
  }
  let candidate: unknown = raw
  if (typeof raw === 'string') {
    if (raw.trim() === '') {
      return {}
    }
    try {
      candidate = JSON.parse(raw) as unknown
    } catch {
      return { error: 'bakedSpec is not valid JSON.' }
    }
  }
  const parsed = parseStackSpec(candidate)
  return parsed.ok
    ? { spec: parsed.spec }
    : { error: `Invalid bakedSpec: ${parsed.errors.join(' ')}` }
}

interface LiveCatalogState {
  loadedKey: string
  loading: boolean
  error: string | undefined
  entries: readonly CatalogStackEntry[]
  loadedSpecs: Map<string, StackSpec>
}

function pickStaticCatalogSpec(
  specs: readonly StackSpec[] | undefined,
  preferredId: string,
): StackSpec | undefined {
  if (specs === undefined || specs.length === 0) {
    return undefined
  }
  return specs.find((item) => item.meta.id === preferredId) ?? specs[0]
}

function resolveCatalogModeSpec(
  props: E1StackPlayerProps,
  selectedCatalogId: string,
  liveCatalog: LiveCatalogState,
): { readonly spec?: StackSpec | undefined; readonly error?: string | undefined } {
  const preferredId = selectedCatalogId || props.stackId || ''
  const staticSpec = pickStaticCatalogSpec(props.catalogSpecs, preferredId)
  if (staticSpec !== undefined) {
    return { spec: staticSpec }
  }
  if (liveCatalog.loading) {
    return { error: 'Loading published JD Edwards Stacks for this station…' }
  }
  if (liveCatalog.error !== undefined) {
    return { error: liveCatalog.error }
  }
  const targetId = preferredId || liveCatalog.entries[0]?.id || ''
  const fetched = targetId ? liveCatalog.loadedSpecs.get(targetId) : undefined
  return fetched !== undefined
    ? { spec: fetched }
    : { error: 'No published Stacks are available in this station catalog.' }
}

function resolveActiveSpec(
  props: E1StackPlayerProps,
  selectedCatalogId: string,
  liveCatalog: LiveCatalogState,
): { readonly spec?: StackSpec | undefined; readonly error?: string | undefined } {
  if (props.mode === 'catalog') {
    return resolveCatalogModeSpec(props, selectedCatalogId, liveCatalog)
  }
  const baked = resolveBakedSpec(props.bakedSpec)
  if (baked.spec !== undefined || baked.error !== undefined) {
    return baked
  }
  const fallback = (props.catalogSpecs ?? []).find((item) => item.meta.id === props.stackId)
  return fallback !== undefined
    ? { spec: fallback }
    : { error: 'Configure bakedSpec or switch mode to "catalog" in Ignition Designer.' }
}

function emitActivityToPerspective(
  entry: ActivityLogEntry,
  emitEvent: IgnitionEventEmitter | undefined,
): void {
  if (emitEvent === undefined || entry.mode !== 'mutation') {
    return
  }
  const payload = {
    orchestration: entry.orchestration,
    label: entry.label,
    status: entry.status,
    durationMs: entry.durationMs,
    message: entry.message,
    timestamp: entry.timestamp,
  }
  if (entry.status === 'success') {
    emitEvent('onMutationSuccess', payload)
  } else if (entry.status === 'unknown') {
    emitEvent('onMutationUnconfirmed', payload)
  } else {
    emitEvent('onMutationFailure', payload)
  }
}

function renderInlineReauthModal(
  reauth: ReauthState,
  onChange: () => void,
  onSubmit: () => void,
): RemixNode {
  if (!reauth.open) {
    return null
  }
  return (
    <ModalDialog
      title="JD Edwards session expired"
      onCancel={() => {
        reauth.open = false
        reauth.password = ''
        onChange()
      }}
      footer={
        <>
          <Button
            variant="secondary"
            disabled={reauth.busy}
            onPress={() => {
              reauth.open = false
              reauth.password = ''
              onChange()
            }}
          >
            Cancel
          </Button>
          <Button variant="primary" disabled={reauth.busy} onPress={onSubmit}>
            {reauth.busy ? 'Signing in…' : 'Sign in & resume'}
          </Button>
        </>
      }
    >
      <div mix={reauthForm}>
        <p mix={reauthCopy}>
          Your JD Edwards AIS session timed out. Sign in below to refresh the Gateway session
          without losing your unsaved screen entries.
        </p>
        {reauth.error ? (
          <Banner tone="danger" headline="Sign-in failed" guidance={reauth.error} />
        ) : null}
        <TextField
          id="e1-ign-reauth-user"
          label="JD Edwards User ID"
          value={reauth.username}
          onChange={(value) => {
            reauth.username = value
            reauth.error = undefined
            onChange()
          }}
        />
        <TextField
          id="e1-ign-reauth-pass"
          label="Password"
          type="password"
          value={reauth.password}
          onChange={(value) => {
            reauth.password = value
            reauth.error = undefined
            onChange()
          }}
        />
        <TextField
          id="e1-ign-reauth-env"
          label="Environment (optional)"
          value={reauth.environment}
          placeholder="JPD920"
          onChange={(value) => {
            reauth.environment = value
            onChange()
          }}
        />
      </div>
    </ModalDialog>
  )
}

interface GatewayTrustState {
  loaded: boolean
  loading: boolean
  status: 'loading' | 'ok' | 'absent' | 'invalid'
  verifyOptions: VerifyStackEnvelopeOptions | undefined
  error: string | undefined
}

interface HostConnections {
  key: string
  sessionId: string
  e1: IgnitionGatewayEnterpriseOne | undefined
  fencedE1: IgnitionGatewayEnterpriseOne | undefined
  runtimeEnv: IgnitionRuntimeEnv | undefined
  activeFenceLease: StationFenceLease | undefined
  mutationNames: ReadonlySet<string>
  tagBridge: PerspectiveTagBridge
  hostController: StackHostController | undefined
  snapshotGuardInput: E1StackPlayerProps['snapshotGuardInput']
  onStationFenceAcquired: ((generation: number) => void) | undefined
  lastSyncedPropUserKey: string | undefined
  lastSyncedPropRolesKey: string | undefined
  lastAppliedHostRolesKey: string | undefined
  lastAppliedHostUserKey: string | undefined
  lastSyncedPropOpCtxKey: string | undefined
  lastSyncedPropEntitlementsKey: string | undefined
  suppressedPropEntitlementsKey: string | undefined
  fenceBindingEpoch: number
  reauthOverrideActive: boolean
  trust: GatewayTrustState
}

function collectMutationNames(spec: StackSpec | undefined): ReadonlySet<string> {
  return new Set(
    Object.values(spec?.orchestrations ?? {})
      .filter((b) => b.mode === 'mutation')
      .map((b) => b.name),
  )
}

function createInitialHostConnections(tagBridge: PerspectiveTagBridge): HostConnections {
  return {
    key: '',
    sessionId: `ignition-session-${Date.now().toString(36)}`,
    e1: undefined,
    fencedE1: undefined,
    runtimeEnv: undefined,
    activeFenceLease: undefined,
    mutationNames: new Set<string>(),
    tagBridge,
    hostController: undefined,
    snapshotGuardInput: undefined,
    onStationFenceAcquired: undefined,
    lastSyncedPropUserKey: undefined,
    lastSyncedPropRolesKey: undefined,
    lastAppliedHostRolesKey: undefined,
    lastAppliedHostUserKey: undefined,
    lastSyncedPropOpCtxKey: undefined,
    lastSyncedPropEntitlementsKey: undefined,
    suppressedPropEntitlementsKey: undefined,
    fenceBindingEpoch: 0,
    reauthOverrideActive: false,
    trust: {
      loaded: false,
      loading: false,
      status: 'loading',
      verifyOptions: undefined,
      error: undefined,
    },
  }
}

const IGNITION_READ_ONLY_SERVICES = new Set([
  'dataservice',
  'dataservice/next',
  'discover',
  'capabilities',
  'defaultconfig',
  'jargon',
  'jargonservice',
  'file/list',
  'file/gettext',
  'file/download',
  'report/status',
  'report/download',
  'watchlist',
  'notifications',
  'notification/discover',
  'widget/discover',
  'widget/discovery',
  'widget/execute',
  'udc',
])

function isReadOnlyIgnitionServiceCall(target: string, payload: unknown): boolean {
  const normalized = target.trim().replace(/^\/+/, '').toLowerCase()
  if (IGNITION_READ_ONLY_SERVICES.has(normalized)) {
    return true
  }
  if (normalized === 'formservice' && typeof payload === 'object' && payload !== null) {
    const action = (payload as Record<string, unknown>)['formServiceAction']
    return typeof action === 'string' && action.trim().toUpperCase() === 'R'
  }
  return false
}

function assertIgnitionMutationGuards(
  conn: HostConnections,
  getSnapshotGuardInput: E1StackPlayerProps['snapshotGuardInput'],
): void {
  const fence = conn.runtimeEnv?.stationFence
  if (fence !== undefined) {
    conn.activeFenceLease ??= fence.acquire(conn.sessionId, Date.now())
    const check = fence.assertFenceToken(conn.activeFenceLease)
    if (!check.ok) {
      throw new AisAuthError('cancelled', check.message, { dispatch: 'not-sent' })
    }
  }
  const guardInput = getSnapshotGuardInput?.()
  if (guardInput !== undefined) {
    const verified = conn.tagBridge.verifySnapshot(guardInput)
    if (!verified.ok) {
      throw new AisAuthError('cancelled', verified.message, { dispatch: 'not-sent' })
    }
  }
}

function isCurrentFenceBinding(
  base: IgnitionGatewayEnterpriseOne,
  conn: HostConnections,
  expectedConnKey: string,
  expectedBindingEpoch: number,
): boolean {
  return (
    conn.e1 === base &&
    conn.key === expectedConnKey &&
    conn.fenceBindingEpoch === expectedBindingEpoch
  )
}

function handleSwitchedFenceBinding(throwOnSwitch: boolean | undefined, phase: string): undefined {
  if (throwOnSwitch === true) {
    throw new AisAuthError(
      'cancelled',
      `Station or session changed ${phase} acquiring station fence; retry required.`,
      { dispatch: 'not-sent' },
    )
  }
  return undefined
}

async function ensureGatewayStationFence(
  base: IgnitionGatewayEnterpriseOne,
  conn: HostConnections,
  onStationFenceAcquired?: (generation: number) => void,
  options?: {
    readonly expectedBindingEpoch?: number | undefined
    readonly throwOnSwitch?: boolean | undefined
  },
): Promise<number | undefined> {
  const expectedConnKey = conn.key
  const expectedBindingEpoch = options?.expectedBindingEpoch ?? conn.fenceBindingEpoch
  if (!isCurrentFenceBinding(base, conn, expectedConnKey, expectedBindingEpoch)) {
    return handleSwitchedFenceBinding(options?.throwOnSwitch, 'before')
  }
  const existing = base.getStationFenceGeneration?.()
  if (existing !== undefined && existing > 0) {
    return existing
  }
  if (base.acquireStationFence === undefined) {
    return undefined
  }
  const acquired = await base.acquireStationFence()
  if (!isCurrentFenceBinding(base, conn, expectedConnKey, expectedBindingEpoch)) {
    return handleSwitchedFenceBinding(options?.throwOnSwitch, 'while')
  }
  onStationFenceAcquired?.(acquired.generation)
  return acquired.generation
}

const IGNITION_CATALOG_READ_ORCHESTRATIONS = new Set<string>([
  DEFAULT_STACK_CATALOG_CONFIG.userRolesOrchestration,
  DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration,
  DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration,
])

function isIgnitionOrchestrationMutation(
  target: string,
  mutationNames: ReadonlySet<string>,
): boolean {
  if (IGNITION_CATALOG_READ_ORCHESTRATIONS.has(target)) {
    return false
  }
  return mutationNames.size === 0 || mutationNames.has(target)
}

function wrapIgnitionFencedEnterpriseOne(
  base: IgnitionGatewayEnterpriseOne,
  conn: HostConnections,
  getSnapshotGuardInput: E1StackPlayerProps['snapshotGuardInput'],
  onStationFenceAcquired?: (generation: number) => void,
): IgnitionGatewayEnterpriseOne {
  const expectedConnKey = conn.key
  const bindingEpoch = conn.fenceBindingEpoch
  const assertBindingCurrent = (phase: string) => {
    if (!isCurrentFenceBinding(base, conn, expectedConnKey, bindingEpoch)) {
      handleSwitchedFenceBinding(true, phase)
    }
  }
  const wrappedClient = wrapOrchestrationClient(base.client, async (call, next) => {
    assertBindingCurrent('before')
    const isMutation =
      call.kind === 'orchestration'
        ? isIgnitionOrchestrationMutation(call.target, conn.mutationNames)
        : !isReadOnlyIgnitionServiceCall(call.target, call.payload)
    if (isMutation) {
      assertIgnitionMutationGuards(conn, getSnapshotGuardInput)
      await ensureGatewayStationFence(base, conn, onStationFenceAcquired, {
        expectedBindingEpoch: bindingEpoch,
        throwOnSwitch: true,
      })
      assertBindingCurrent('while')
    }
    return next()
  })
  const baseInvokeWithFiles = base.client.invokeWithFiles?.bind(base.client)
  const client =
    baseInvokeWithFiles !== undefined
      ? {
          ...wrappedClient,
          async invokeWithFiles(
            orchestration: string,
            payload: Parameters<typeof baseInvokeWithFiles>[1],
            files: Parameters<typeof baseInvokeWithFiles>[2],
            options?: Parameters<typeof baseInvokeWithFiles>[3],
          ) {
            assertBindingCurrent('before')
            const isReadOnlyDownload =
              (files === null || files.length === 0) &&
              options?.mode === 'read' &&
              options?.isDownload === true &&
              options?.fence === undefined
            if (!isReadOnlyDownload) {
              assertIgnitionMutationGuards(conn, getSnapshotGuardInput)
              await ensureGatewayStationFence(base, conn, onStationFenceAcquired, {
                expectedBindingEpoch: bindingEpoch,
                throwOnSwitch: true,
              })
              assertBindingCurrent('while')
            }
            return baseInvokeWithFiles(orchestration, payload, files, options)
          },
        }
      : wrappedClient
  const rootSym = Symbol.for('rondo.rootOrchestrationClient')
  const rootClient = (base.client as unknown as Record<symbol, unknown>)[rootSym] ?? base.client
  if (!(rootSym in client)) {
    Object.defineProperty(client, rootSym, { value: rootClient, enumerable: false })
  }
  const acquireStationFenceFn = base.acquireStationFence
  const getStationFenceGenFn = base.getStationFenceGeneration
  const setStationFenceGenFn = base.setStationFenceGeneration
  const userSnapshot: EnterpriseUser = {
    ...base.user,
    ...(base.user.roles !== undefined ? { roles: [...base.user.roles] } : {}),
  }
  return {
    user: userSnapshot,
    client,
    connectionProfile: base.connectionProfile,
    stationKey: base.stationKey,
    targetIdentity: base.targetIdentity,
    setUser: (user) => base.setUser(user),
    authenticateSession: (creds) => base.authenticateSession(creds),
    checkHealth: () => base.checkHealth(),
    ...(acquireStationFenceFn !== undefined
      ? { acquireStationFence: () => acquireStationFenceFn() }
      : {}),
    ...(getStationFenceGenFn !== undefined
      ? { getStationFenceGeneration: () => getStationFenceGenFn() }
      : {}),
    ...(setStationFenceGenFn !== undefined
      ? { setStationFenceGeneration: (gen: number | undefined) => setStationFenceGenFn(gen) }
      : {}),
  }
}

function resetRuntimeEnvForKey(
  conn: HostConnections,
  props: E1StackPlayerProps,
  key: string,
  keyChanged: boolean,
): IgnitionRuntimeEnv {
  if (conn.runtimeEnv !== undefined && !keyChanged) {
    return conn.runtimeEnv
  }
  conn.runtimeEnv?.stationFence.disconnectSession(conn.sessionId)
  if (keyChanged) {
    conn.hostController?.dispose()
    conn.hostController = undefined
  }
  conn.key = key
  conn.runtimeEnv = createIgnitionRuntimeEnv({
    basePath: props.basePath,
    connectionProfile: props.connectionProfile,
    stationKey: props.stationKey ?? 'hmi-station',
    csrfToken: props.csrfToken,
    perspectiveSessionToken: props.perspectiveSessionToken,
    tagBridge: conn.tagBridge,
    fetch: props.fetch,
  })
  conn.activeFenceLease = conn.runtimeEnv.stationFence.acquire(conn.sessionId, Date.now())
  conn.fencedE1 = undefined
  return conn.runtimeEnv
}

function connectionKeyFor(props: E1StackPlayerProps): string {
  const base = props.basePath ?? '/data/e1-stacks'
  const profile = props.connectionProfile ?? 'default'
  const station = props.stationKey ?? 'hmi-station'
  return `${base}|${profile}|${station}`
}

function isPerspectiveTokenPending(props: E1StackPlayerProps): boolean {
  return (
    typeof props.perspectiveSessionToken === 'function' &&
    (props.perspectiveSessionToken() ?? '').trim() === ''
  )
}

function propRolesFingerprint(roles: readonly string[] | undefined): string {
  if (roles === undefined) {
    return '__unset__'
  }
  return roles.join('\0')
}

function propOperatingContextFingerprint(ctx: HostOperatingContext | undefined): string {
  if (ctx === undefined) {
    return '__unset__'
  }
  const branches = (ctx.authorizedBranches ?? []).map((b) => `${b.code}:${b.label ?? ''}`).join(',')
  const entitlements = ctx.entitlements !== undefined ? ctx.entitlements.join(',') : '__unset__'
  return [
    ctx.branchPlant ?? '',
    ctx.workCenter ?? '',
    ctx.employeeId ?? '',
    branches,
    entitlements,
  ].join('\0')
}

function effectiveHostRoles(
  conn: HostConnections,
  propRoles: readonly string[] | undefined,
): readonly string[] | undefined {
  const nextKey = propRolesFingerprint(propRoles)
  if (propRoles !== undefined && propRoles.length === 0) {
    // An explicitly empty roles array always expresses zero roles, even under reauth override.
    if (nextKey !== conn.lastSyncedPropRolesKey) {
      conn.reauthOverrideActive = false
    }
    conn.lastSyncedPropRolesKey = nextKey
    return propRoles
  }
  if (conn.reauthOverrideActive) {
    if (nextKey === conn.lastSyncedPropRolesKey) {
      // Preserve server-confirmed reauth roles until Perspective supplies an updated roles prop.
      return undefined
    }
    conn.reauthOverrideActive = false
  }
  conn.lastSyncedPropRolesKey = nextKey
  return propRoles
}

function propUserFingerprint(user: EnterpriseUser | undefined): string | undefined {
  if (user === undefined) {
    return undefined
  }
  const rolesKey = user.roles !== undefined ? user.roles.join(',') : '__unset__'
  return [user.userId, user.environment ?? '', user.role ?? '', rolesKey].join('\0')
}

function syncHostUserIfChanged(conn: HostConnections, nextUser: EnterpriseUser | undefined): void {
  if (conn.e1 === undefined || nextUser === undefined) {
    return
  }
  const nextPropKey = propUserFingerprint(nextUser)
  if (nextPropKey === conn.lastSyncedPropUserKey) {
    return
  }
  conn.lastSyncedPropUserKey = nextPropKey
  const prev = conn.e1.user
  const prevRoles = propRolesFingerprint(prev.roles)
  const nextRoles = propRolesFingerprint(nextUser.roles)
  if (
    prev.userId !== nextUser.userId ||
    prev.environment !== nextUser.environment ||
    prev.role !== nextUser.role ||
    prevRoles !== nextRoles
  ) {
    conn.e1.setUser(nextUser)
    conn.fencedE1 = undefined
  }
}

function maybeEagerAcquireStationFence(
  activeBase: IgnitionGatewayEnterpriseOne,
  conn: HostConnections,
  props: E1StackPlayerProps,
): void {
  if (activeBase.acquireStationFence !== undefined && !isPerspectiveTokenPending(props)) {
    void ensureGatewayStationFence(activeBase, conn, props.onStationFenceAcquired).catch(
      () => undefined,
    )
  }
}

function syncHostBaseEnterpriseOne(
  conn: HostConnections,
  props: E1StackPlayerProps,
  keyChanged: boolean,
  onSessionExpired: () => void,
): IgnitionGatewayEnterpriseOne {
  if (props.enterpriseOne !== undefined) {
    if (conn.e1 !== props.enterpriseOne || keyChanged) {
      if (keyChanged && conn.e1 === props.enterpriseOne) {
        props.enterpriseOne.setStationFenceGeneration?.(undefined)
      }
      conn.e1 = props.enterpriseOne
      conn.lastSyncedPropUserKey = propUserFingerprint(props.user)
      conn.fencedE1 = undefined
    }
    return conn.e1
  }
  if (conn.e1 === undefined || keyChanged) {
    conn.e1 = createIgnitionGatewayClient({
      basePath: props.basePath,
      connectionProfile: props.connectionProfile,
      stationKey: props.stationKey,
      user: props.user ?? { userId: '' },
      csrfToken: props.csrfToken,
      perspectiveSessionToken: props.perspectiveSessionToken,
      fetch: props.fetch,
      onSessionExpired,
    })
    conn.lastSyncedPropUserKey = propUserFingerprint(props.user)
    conn.fencedE1 = undefined
    return conn.e1
  }
  syncHostUserIfChanged(conn, props.user)
  return conn.e1
}

function bindFencedClientAndCallbacks(
  conn: HostConnections,
  activeBase: IgnitionGatewayEnterpriseOne,
  props: E1StackPlayerProps,
): IgnitionGatewayEnterpriseOne {
  conn.fenceBindingEpoch += 1
  const bindingEpoch = conn.fenceBindingEpoch
  const fenced = wrapIgnitionFencedEnterpriseOne(
    activeBase,
    conn,
    props.snapshotGuardInput,
    props.onStationFenceAcquired,
  )
  conn.fencedE1 = fenced
  props.registerAcquireStationFence?.(() =>
    ensureGatewayStationFence(activeBase, conn, props.onStationFenceAcquired, {
      expectedBindingEpoch: bindingEpoch,
    }),
  )
  props.registerClearStationFence?.(() => {
    activeBase.setStationFenceGeneration?.(undefined)
  })
  return fenced
}

function ensureHostConnections(
  conn: HostConnections,
  props: E1StackPlayerProps,
  onSessionExpired: () => void,
): { readonly e1: IgnitionGatewayEnterpriseOne; readonly runtimeEnv: IgnitionRuntimeEnv } {
  const key = connectionKeyFor(props)
  const keyChanged = conn.key !== key
  const runtimeEnv = resetRuntimeEnvForKey(conn, props, key, keyChanged)
  const activeBase = syncHostBaseEnterpriseOne(conn, props, keyChanged, onSessionExpired)
  conn.snapshotGuardInput = props.snapshotGuardInput
  conn.onStationFenceAcquired = props.onStationFenceAcquired
  if (conn.fencedE1 === undefined) {
    const fenced = bindFencedClientAndCallbacks(conn, activeBase, props)
    maybeEagerAcquireStationFence(activeBase, conn, props)
    return { e1: fenced, runtimeEnv }
  }
  return { e1: conn.fencedE1, runtimeEnv }
}

function fetchCatalogSpecEntry(
  conn: HostConnections,
  liveCatalog: LiveCatalogState,
  entry: CatalogStackEntry,
  expectedKey: string,
  onSelected: (id: string) => void,
  render: () => void,
): void {
  if (liveCatalog.loadedSpecs.has(entry.id) || conn.hostController === undefined) {
    return
  }
  const controller = conn.hostController
  liveCatalog.loading = true
  liveCatalog.error = undefined
  render()
  void controller.openStack(entry).then((loadedSpec) => {
    if (liveCatalog.loadedKey !== expectedKey) {
      return
    }
    const snap = controller.getSnapshot()
    if (loadedSpec !== undefined) {
      const targets = resolveStackTargets(loadedSpec)
      if (loadedSpec.meta.targets !== undefined && !targets.includes('ignition')) {
        liveCatalog.error = `Stack "${loadedSpec.meta.title}" does not target Ignition HMI.`
      } else {
        liveCatalog.loadedSpecs.set(entry.id, loadedSpec)
        onSelected(entry.id)
      }
    } else if (snap.error !== undefined) {
      liveCatalog.error = snap.error
    }
    liveCatalog.loading = false
    render()
  })
}

function loadLiveStationCatalog(options: {
  readonly conn: HostConnections
  readonly liveCatalog: LiveCatalogState
  readonly props: E1StackPlayerProps
  readonly key: string
  readonly getSelectedId: () => string
  readonly onSelected: (id: string) => void
  readonly render: () => void
}): void {
  const { conn, liveCatalog, props, key, getSelectedId, onSelected, render } = options
  const controller = conn.hostController
  if (controller === undefined) {
    return
  }
  liveCatalog.loadedKey = key
  liveCatalog.loading = true
  liveCatalog.error = undefined
  liveCatalog.loadedSpecs.clear()
  render()
  void controller.loadCatalog().then((stacks) => {
    if (liveCatalog.loadedKey !== key) {
      return
    }
    const snap = controller.getSnapshot()
    liveCatalog.entries = stacks
    if (snap.error !== undefined) {
      liveCatalog.error = snap.error
      liveCatalog.loading = false
      render()
      return
    }
    const preferred = stacks.find((s) => s.id === (getSelectedId() || props.stackId)) ?? stacks[0]
    if (preferred === undefined) {
      liveCatalog.loading = false
      render()
      return
    }
    onSelected(preferred.id)
    fetchCatalogSpecEntry(conn, liveCatalog, preferred, key, onSelected, render)
  })
}

function renderCatalogSelectorBar(options: {
  readonly mode: E1StackPlayerProps['mode']
  readonly staticSpecs: readonly StackSpec[]
  readonly liveCatalog: LiveCatalogState
  readonly activeId: string
  readonly onSelect: (nextId: string) => void
  readonly onRefresh: () => void
}): RemixNode {
  const { mode, staticSpecs, liveCatalog, activeId, onSelect, onRefresh } = options
  if (mode !== 'catalog') {
    return null
  }
  const isDynamic = staticSpecs.length === 0
  const catalogOptions = isDynamic
    ? liveCatalog.entries.map((item) => ({ value: item.id, label: item.title }))
    : staticSpecs.map((item) => ({ value: item.meta.id, label: item.meta.title }))
  if (!isDynamic && catalogOptions.length <= 1) {
    return null
  }
  return (
    <div mix={catalogBar}>
      {catalogOptions.length > 0 ? (
        <SelectField
          id="e1-ign-catalog-select"
          label="Active Stack"
          value={activeId}
          options={catalogOptions}
          onChange={onSelect}
        />
      ) : null}
      {isDynamic ? (
        <Button size="sm" variant="secondary" disabled={liveCatalog.loading} onPress={onRefresh}>
          {liveCatalog.loading ? 'Refreshing…' : 'Refresh Catalog'}
        </Button>
      ) : null}
    </div>
  )
}

function submitInlineReauth(
  conn: HostConnections,
  getLatestProps: () => E1StackPlayerProps,
  reauth: ReauthState,
  render: () => void,
): void {
  if (conn.e1 === undefined || reauth.username.trim() === '' || reauth.password === '') {
    reauth.error = 'Enter both your JD Edwards user ID and password.'
    render()
    return
  }
  reauth.busy = true
  reauth.error = undefined
  render()
  void conn.e1
    .authenticateSession({
      username: reauth.username.trim(),
      password: reauth.password,
      environment: reauth.environment.trim() || undefined,
    })
    .then(() => {
      reauth.open = false
      reauth.password = ''
      reauth.busy = false
      conn.reauthOverrideActive = true
      const latestProps = getLatestProps()
      const effectiveRoles = effectiveHostRoles(conn, latestProps.roles)
      const latestOpCtxKey = propOperatingContextFingerprint(latestProps.operatingContext)
      const latestEntKey = propEntitlementsFingerprint(latestProps.operatingContext)
      conn.lastAppliedHostRolesKey = propRolesFingerprint(effectiveRoles)
      conn.lastAppliedHostUserKey =
        conn.e1 !== undefined ? propUserFingerprint(conn.e1.user) : undefined
      conn.lastSyncedPropOpCtxKey = latestOpCtxKey
      conn.lastSyncedPropEntitlementsKey = latestEntKey
      conn.suppressedPropEntitlementsKey = latestEntKey !== '__unset__' ? latestEntKey : undefined
      conn.fencedE1 = undefined
      if (conn.e1 !== undefined) {
        bindFencedClientAndCallbacks(conn, conn.e1, latestProps)
      }
      const baseForController = conn.fencedE1 ?? conn.e1
      if (baseForController !== undefined) {
        conn.hostController?.completeReauth(
          wrapEffectiveHostEnterpriseOne(baseForController, effectiveRoles),
          stripStaleOperatingContextEntitlements(latestProps.operatingContext),
        )
      }
      render()
    })
    .catch((caught: unknown) => {
      reauth.busy = false
      reauth.error = caught instanceof Error ? caught.message : String(caught)
      render()
    })
}

function renderHostStageBody(options: {
  readonly conn: HostConnections
  readonly spec: StackSpec | undefined
  readonly error: string | undefined
  readonly props: E1StackPlayerProps
  readonly e1: IgnitionGatewayEnterpriseOne
  readonly tagBridge: PerspectiveTagBridge
  readonly runtimeEnv: StackRuntimeEnv
  readonly operatingContext: HostOperatingContext | undefined
  readonly onSwitchBranchPlant: (branchPlant: string) => void
  readonly emitEvent: IgnitionEventEmitter | undefined
  readonly onCardId: (stackId: string, cardId: string) => void
}): RemixNode {
  const {
    conn,
    spec,
    error,
    props,
    e1,
    tagBridge,
    runtimeEnv,
    operatingContext,
    onSwitchBranchPlant,
    emitEvent,
    onCardId,
  } = options
  if (spec === undefined) {
    return (
      <StateScreen
        icon="alert"
        tone="warning"
        title="E1 Stack Player not configured"
        message={error ?? 'Provide a validated StackSpec to run on this HMI screen.'}
      />
    )
  }
  const effectiveRoles = effectiveHostRoles(conn, props.roles)
  return (
    <StackRenderer
      spec={spec}
      enterpriseOne={e1}
      roles={effectiveRoles}
      operatingContext={operatingContext}
      onSwitchBranchPlant={onSwitchBranchPlant}
      viewport={props.viewport ?? 'hmi'}
      tagBridge={tagBridge}
      gatewayConnected={props.gatewayConnected ?? true}
      effectMode="live"
      runtimeEnv={runtimeEnv}
      onActivity={(entry) => emitActivityToPerspective(entry, emitEvent)}
      onStateChange={(snap) => onCardId(spec.meta.id, snap.cardId)}
    />
  )
}

function effectiveIgnitionVerifyOptions(
  trust: GatewayTrustState,
  props: E1StackPlayerProps,
): VerifyStackEnvelopeOptions | undefined {
  if (trust.status === 'ok') {
    return trust.verifyOptions
  }
  if (trust.status === 'absent') {
    return props.verifyOptions
  }
  return undefined
}

function wrapEffectiveHostEnterpriseOne(
  e1: IgnitionGatewayEnterpriseOne,
  effectiveRoles: readonly string[] | undefined,
): IgnitionGatewayEnterpriseOne {
  const roleOverride = effectiveRoles?.[0]
  return {
    get user() {
      if (effectiveRoles !== undefined) {
        return {
          ...e1.user,
          role: roleOverride ?? '',
          roles: effectiveRoles,
        }
      }
      const activeRole = e1.user.role ?? '*ALL'
      return { ...e1.user, role: activeRole }
    },
    client: e1.client,
    connectionProfile: e1.connectionProfile,
    stationKey: e1.stationKey,
    targetIdentity: e1.targetIdentity,
    setUser: (user) => e1.setUser(user),
    authenticateSession: (creds) => e1.authenticateSession(creds),
    checkHealth: () => e1.checkHealth(),
  }
}

function mergeHostPropOperatingContext(
  controller: StackHostController,
  propCtx: HostOperatingContext,
): HostOperatingContext {
  if (propCtx.entitlements !== undefined) {
    return propCtx
  }
  const existingEntitlements = controller.getSnapshot().operatingContext.entitlements
  return existingEntitlements !== undefined
    ? { ...propCtx, entitlements: existingEntitlements }
    : propCtx
}

function stripStaleOperatingContextEntitlements(
  propCtx: HostOperatingContext | undefined,
): HostOperatingContext | undefined {
  if (propCtx === undefined || propCtx.entitlements === undefined) {
    return propCtx
  }
  const { entitlements: _drop, ...rest } = propCtx
  return rest
}

function propEntitlementsFingerprint(ctx: HostOperatingContext | undefined): string {
  if (ctx?.entitlements === undefined) {
    return '__unset__'
  }
  const normalized = [
    ...new Set(ctx.entitlements.map((e) => e.trim().toUpperCase()).filter((e) => e !== '')),
  ].toSorted()
  return JSON.stringify(normalized)
}

function resolvePostReauthOperatingContext(
  conn: HostConnections,
  propCtx: HostOperatingContext | undefined,
  entitlementsKey: string,
): HostOperatingContext | undefined {
  const unchanged =
    entitlementsKey === conn.lastSyncedPropEntitlementsKey ||
    entitlementsKey === conn.suppressedPropEntitlementsKey
  if (unchanged && entitlementsKey !== '__unset__') {
    conn.suppressedPropEntitlementsKey = entitlementsKey
    return stripStaleOperatingContextEntitlements(propCtx)
  }
  if (entitlementsKey !== '__unset__') {
    conn.suppressedPropEntitlementsKey = undefined
  }
  return propCtx
}

function resolveUpdatedPropOperatingContext(
  conn: HostConnections,
  propCtx: HostOperatingContext,
  entitlementsKey: string,
): HostOperatingContext {
  if (entitlementsKey === '__unset__') {
    // Omitting `entitlements` on a branch/workCenter update must NOT clear suppression of an older list.
    return propCtx
  }
  if (
    conn.suppressedPropEntitlementsKey !== undefined &&
    entitlementsKey === conn.suppressedPropEntitlementsKey
  ) {
    return stripStaleOperatingContextEntitlements(propCtx) ?? propCtx
  }
  conn.suppressedPropEntitlementsKey = undefined
  return propCtx
}

function ensureIgnitionHostController(
  conn: HostConnections,
  e1: IgnitionGatewayEnterpriseOne,
  props: E1StackPlayerProps,
  verifyOptions: VerifyStackEnvelopeOptions | undefined,
): void {
  const effectiveRoles = effectiveHostRoles(conn, props.roles)
  const effectiveRolesKey = propRolesFingerprint(effectiveRoles)
  const currentUserKey = propUserFingerprint(e1.user)
  const opCtxKey = propOperatingContextFingerprint(props.operatingContext)
  const entitlementsKey = propEntitlementsFingerprint(props.operatingContext)
  if (conn.hostController === undefined) {
    const initialOpCtx =
      props.operatingContext !== undefined
        ? resolveUpdatedPropOperatingContext(conn, props.operatingContext, entitlementsKey)
        : undefined
    conn.lastAppliedHostRolesKey = effectiveRolesKey
    conn.lastAppliedHostUserKey = currentUserKey
    conn.lastSyncedPropOpCtxKey = opCtxKey
    conn.lastSyncedPropEntitlementsKey = entitlementsKey
    conn.hostController = createStackHostController({
      mode: props.mode === 'catalog' ? 'catalog' : 'baked',
      enterpriseOne: wrapEffectiveHostEnterpriseOne(e1, effectiveRoles),
      catalogConfig: DEFAULT_STACK_CATALOG_CONFIG,
      verifyOptions,
      operatingContext: initialOpCtx,
    })
  } else if (
    effectiveRolesKey !== conn.lastAppliedHostRolesKey ||
    currentUserKey !== conn.lastAppliedHostUserKey
  ) {
    const nextOpCtx = resolvePostReauthOperatingContext(
      conn,
      props.operatingContext,
      entitlementsKey,
    )
    conn.lastAppliedHostRolesKey = effectiveRolesKey
    conn.lastAppliedHostUserKey = currentUserKey
    conn.lastSyncedPropOpCtxKey = opCtxKey
    conn.lastSyncedPropEntitlementsKey = entitlementsKey
    conn.hostController.completeReauth(
      wrapEffectiveHostEnterpriseOne(e1, effectiveRoles),
      nextOpCtx,
    )
  } else if (props.operatingContext !== undefined && opCtxKey !== conn.lastSyncedPropOpCtxKey) {
    const filteredOpCtx = resolveUpdatedPropOperatingContext(
      conn,
      props.operatingContext,
      entitlementsKey,
    )
    conn.lastSyncedPropOpCtxKey = opCtxKey
    conn.lastSyncedPropEntitlementsKey = entitlementsKey
    conn.hostController.setOperatingContext(
      mergeHostPropOperatingContext(conn.hostController, filteredOpCtx),
    )
  }
}

function requestGatewayTrust(
  conn: HostConnections,
  props: E1StackPlayerProps,
  handle: Handle<IgnitionStackHostProps>,
): void {
  if (conn.trust.loading || conn.trust.loaded || isPerspectiveTokenPending(props)) {
    return
  }
  conn.trust.loading = true
  handle.queueTask(() => {
    void loadIgnitionTrustConfig({
      basePath: props.basePath,
      connectionProfile: props.connectionProfile,
      stationKey: props.stationKey,
      csrfToken: props.csrfToken,
      perspectiveSessionToken: props.perspectiveSessionToken,
      fetch: props.fetch,
    }).then((result) => {
      conn.trust.loading = false
      conn.trust.loaded = true
      if (result.status === 'ok') {
        conn.trust.status = 'ok'
        conn.trust.verifyOptions = result.verifyOptions
        conn.trust.error = undefined
      } else if (result.status === 'absent') {
        conn.trust.status = 'absent'
        conn.trust.verifyOptions = undefined
        conn.trust.error = undefined
      } else {
        conn.trust.status = 'invalid'
        conn.trust.verifyOptions = undefined
        conn.trust.error = result.error
      }
      requestRender(handle)
    })
  })
}

function needsLiveCatalogLoad(
  props: E1StackPlayerProps,
  staticCount: number,
  liveCatalog: LiveCatalogState,
  liveCatalogKey: string,
): boolean {
  return props.mode === 'catalog' && staticCount === 0 && liveCatalog.loadedKey !== liveCatalogKey
}

function renderTrustGate(
  trust: GatewayTrustState,
  props: E1StackPlayerProps,
  staticSpecs: readonly StackSpec[],
): RemixNode {
  if (trust.status === 'invalid') {
    return (
      <StateScreen
        icon="alert"
        tone="danger"
        title="Ignition trust configuration is invalid"
        message={`${trust.error ?? 'Unknown error'} Fix Gateway trust.json or the trust route before loading signed Stacks.`}
      />
    )
  }
  if (props.mode === 'catalog' && !trust.loaded && staticSpecs.length === 0) {
    return (
      <StateScreen
        icon="info"
        tone="neutral"
        title="Loading Gateway trust configuration…"
        message="Checking the Ignition Gateway trust manifest before loading published Stacks."
      />
    )
  }
  return null
}

function resolveTrustedActiveSpec(
  trust: GatewayTrustState,
  props: E1StackPlayerProps,
  selectedCatalogId: string,
  liveCatalog: LiveCatalogState,
): { readonly spec?: StackSpec | undefined; readonly error?: string | undefined } {
  if (trust.status === 'invalid') {
    return {}
  }
  return resolveActiveSpec(props, selectedCatalogId, liveCatalog)
}

interface HostContentOptions {
  readonly conn: HostConnections
  readonly props: E1StackPlayerProps
  readonly e1: IgnitionGatewayEnterpriseOne
  readonly runtimeEnv: StackRuntimeEnv
  readonly tagBridge: PerspectiveTagBridge
  readonly liveCatalog: LiveCatalogState
  readonly staticSpecs: readonly StackSpec[]
  readonly spec: StackSpec | undefined
  readonly error: string | undefined
  readonly operatingContext: HostOperatingContext | undefined
  readonly reauth: ReauthState
  readonly selectedCatalogId: string
  readonly emitEvent: IgnitionEventEmitter | undefined
  readonly onSwitchBranchPlant: (branchPlant: string) => void
  readonly onSelectCatalog: (nextId: string) => void
  readonly onRefreshCatalog: () => void
  readonly onCardId: (stackId: string, cardId: string) => void
  readonly getLatestProps: () => E1StackPlayerProps
  readonly render: () => void
}

function renderIgnitionHostContent(options: HostContentOptions): RemixNode {
  const {
    conn,
    props,
    e1,
    runtimeEnv,
    tagBridge,
    liveCatalog,
    staticSpecs,
    spec,
    error,
    operatingContext,
    reauth,
    selectedCatalogId,
    emitEvent,
    onSwitchBranchPlant,
    onSelectCatalog,
    onRefreshCatalog,
    onCardId,
    getLatestProps,
    render,
  } = options
  return (
    <>
      {renderCatalogSelectorBar({
        mode: props.mode,
        staticSpecs,
        liveCatalog,
        activeId: spec?.meta.id ?? selectedCatalogId,
        onSelect: onSelectCatalog,
        onRefresh: onRefreshCatalog,
      })}
      {renderHostStageBody({
        conn,
        spec,
        error,
        props,
        e1,
        tagBridge,
        runtimeEnv,
        operatingContext,
        onSwitchBranchPlant,
        emitEvent,
        onCardId,
      })}
      {renderInlineReauthModal(reauth, render, () =>
        submitInlineReauth(conn, getLatestProps, reauth, render),
      )}
    </>
  )
}

function buildLiveCatalogKey(
  conn: HostConnections,
  e1: IgnitionGatewayEnterpriseOne,
  props: E1StackPlayerProps,
): string {
  const effectiveRoles = effectiveHostRoles(conn, props.roles)
  const activeRolesKey = propRolesFingerprint(effectiveRoles ?? e1.user.roles)
  const scopeEpoch = conn.hostController?.getSnapshot().scopeEpoch ?? 0
  return [
    conn.key,
    e1.user.userId,
    e1.user.environment ?? '',
    e1.user.role ?? '',
    activeRolesKey,
    String(scopeEpoch),
    props.stackId ?? '',
  ].join('|')
}

function maybeTriggerLiveCatalogLoad(options: {
  readonly conn: HostConnections
  readonly props: E1StackPlayerProps
  readonly e1: IgnitionGatewayEnterpriseOne
  readonly staticCount: number
  readonly liveCatalog: LiveCatalogState
  readonly handle: Handle<IgnitionStackHostProps>
  readonly getSelectedId: () => string
  readonly onSelected: (id: string) => void
  readonly render: () => void
}): void {
  const { conn, props, e1, staticCount, liveCatalog, handle, getSelectedId, onSelected, render } =
    options
  if (!conn.trust.loaded) {
    return
  }
  const liveCatalogKey = buildLiveCatalogKey(conn, e1, props)
  if (!needsLiveCatalogLoad(props, staticCount, liveCatalog, liveCatalogKey)) {
    return
  }
  liveCatalog.loadedKey = liveCatalogKey
  liveCatalog.loading = true
  handle.queueTask(() =>
    loadLiveStationCatalog({
      conn,
      liveCatalog,
      props,
      key: liveCatalogKey,
      getSelectedId,
      onSelected,
      render,
    }),
  )
}

function scheduleTagInputSync(
  handle: Handle<IgnitionStackHostProps>,
  tagBridge: PerspectiveTagBridge,
  tagInputs: PerspectiveTagInputMap | undefined,
): void {
  // Sync after commit: notifying StackSession synchronously during this render re-enters the
  // Remix scheduler and can leave stale fault banners and modals after later updates.
  handle.queueTask(() => {
    tagBridge.syncInputs(tagInputs)
  })
}

/**
 * Pure Remix 3 host rendered inside Ignition Perspective's `E1StackPlayerBridge`.
 * Preserves unsaved `StackSession` state across inline `444` re-authentication and live tag ticks.
 */
export function IgnitionStackHost(handle: Handle<IgnitionStackHostProps>) {
  let selectedCatalogId = ''
  let lastCardId = ''
  let writeTagHandler = handle.props.playerProps.onWriteTag
  const tagBridge = createPerspectiveTagBridge((tagKey, value, context) => {
    if (writeTagHandler === undefined) {
      return {
        status: 'rejected',
        message: `Ignition ComponentModelDelegate writeTag handler is not connected for tag "${tagKey}".`,
      }
    }
    return writeTagHandler(tagKey, value, context)
  })
  const conn: HostConnections = createInitialHostConnections(tagBridge)
  handle.signal.addEventListener(
    'abort',
    () => {
      conn.runtimeEnv?.stationFence.disconnectSession(conn.sessionId)
      conn.hostController?.dispose()
    },
    { once: true },
  )
  const liveCatalog: LiveCatalogState = {
    loadedKey: '',
    loading: false,
    error: undefined,
    entries: [],
    loadedSpecs: new Map<string, StackSpec>(),
  }
  const reauth: ReauthState = {
    open: false,
    username: handle.props.playerProps.user?.userId ?? '',
    password: '',
    environment: handle.props.playerProps.user?.environment ?? '',
    busy: false,
    error: undefined,
  }
  const render = () => requestRender(handle)
  const setSelectedId = (id: string) => {
    selectedCatalogId = id
  }
  const resolveHostOperatingContext = (props: E1StackPlayerProps) =>
    conn.hostController?.getSnapshot().operatingContext ?? props.operatingContext
  const handleSwitchBranchPlant = (nextBranch: string) => {
    if (conn.hostController?.switchBranchPlant(nextBranch)) {
      render()
    }
  }
  const openReauth = () => {
    conn.hostController?.notifySessionExpired()
    reauth.open = true
    reauth.username = reauth.username || (handle.props.playerProps.user?.userId ?? '')
    reauth.error = undefined
    render()
  }

  return () => {
    const props = handle.props.playerProps
    writeTagHandler = props.onWriteTag
    scheduleTagInputSync(handle, tagBridge, props.tagInputs)
    const { e1, runtimeEnv } = ensureHostConnections(conn, props, openReauth)
    const staticSpecs = props.catalogSpecs ?? []
    requestGatewayTrust(conn, props, handle)
    const trust = conn.trust
    const verifyOptions = effectiveIgnitionVerifyOptions(trust, props)
    if (trust.loaded) {
      ensureIgnitionHostController(conn, e1, props, verifyOptions)
    }
    maybeTriggerLiveCatalogLoad({
      conn,
      props,
      e1,
      staticCount: staticSpecs.length,
      liveCatalog,
      handle,
      getSelectedId: () => selectedCatalogId,
      onSelected: setSelectedId,
      render,
    })
    const { spec, error } = resolveTrustedActiveSpec(trust, props, selectedCatalogId, liveCatalog)
    conn.mutationNames = collectMutationNames(spec)
    const isDark = isDarkPerspectiveTheme(props.theme)
    const isHmi = (props.viewport ?? 'hmi') === 'hmi'
    const operatingContext = resolveHostOperatingContext(props)
    const gate = renderTrustGate(trust, props, staticSpecs)

    return (
      <div
        data-e1-ignition-theme={isDark ? 'dark' : 'light'}
        data-e1-ignition-density={isHmi ? 'hmi' : 'standard'}
        mix={[hostShell, isHmi ? hmiDensityScope : undefined, isDark ? darkThemeScope : undefined]}
      >
        {gate ??
          renderIgnitionHostContent({
            conn,
            props,
            e1,
            runtimeEnv,
            tagBridge,
            liveCatalog,
            staticSpecs,
            spec,
            error,
            operatingContext,
            reauth,
            selectedCatalogId,
            emitEvent: handle.props.emitEvent,
            onSwitchBranchPlant: handleSwitchBranchPlant,
            onSelectCatalog: (nextId) => {
              selectedCatalogId = nextId
              const liveEntry = liveCatalog.entries.find((item) => item.id === nextId)
              if (staticSpecs.length === 0 && liveEntry !== undefined) {
                fetchCatalogSpecEntry(
                  conn,
                  liveCatalog,
                  liveEntry,
                  liveCatalog.loadedKey,
                  setSelectedId,
                  render,
                )
              } else {
                render()
              }
            },
            onRefreshCatalog: () =>
              loadLiveStationCatalog({
                conn,
                liveCatalog,
                props,
                key: buildLiveCatalogKey(conn, e1, props),
                getSelectedId: () => selectedCatalogId,
                onSelected: setSelectedId,
                render,
              }),
            onCardId: (stackId, cardId) => {
              if (cardId !== lastCardId) {
                lastCardId = cardId
                handle.props.emitEvent?.('onCardChanged', { stackId, cardId })
              }
            },
            getLatestProps: () => handle.props.playerProps,
            render,
          })}
      </div>
    )
  }
}

const hostShell = css({
  background: color.page,
  color: color.text,
  padding: '12px',
  minHeight: '100%',
  boxSizing: 'border-box',
  display: 'grid',
  gap: '10px',
  alignContent: 'start',
})
const catalogBar = css({
  padding: '8px 10px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const reauthForm = css({ display: 'grid', gap: '10px' })
const reauthCopy = css({
  margin: 0,
  fontSize: typeScale.sm,
  color: color.textSecondary,
  lineHeight: 1.5,
})
