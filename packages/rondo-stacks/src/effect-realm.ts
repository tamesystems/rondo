import { JdeConfigurationError } from '@tamesystems/jde-wire'
import type {
  AISServiceOptions,
  EnterpriseOne,
  OrchestrationClient,
  OrchestrationDispatchOptions,
  OrchestrationPayload,
} from '@tamesystems/rondo-host'

import type { StackEffectMode, StackRuntimeEnv } from './bulk-recovery.ts'
import type { DurableWriteIntent } from './durable-write-capability.ts'
import { isReadOnlyAisServiceCall } from './transport-ports.ts'

// GC-10.1 / SOL-02 Object-Capability Effect Realms & Read-Only Membranes.
//
// Splits execution into two structurally distinct realms:
// - `RehearsalRealm` (`preview`, `design`, `read-only`, `simulation`, `demo`): holds NO
//   `liveGateway` capability at all. Real/live transports cannot receive writes, prints, tag
//   writes, UBE submissions, or shell mutations. Only an explicitly marked in-memory offline mock
//   (`markOfflineMockEnterpriseOne`) may execute sandbox simulation replies in `simulation` mode.
// - `LiveRealm` (`live` only): sole owner of an unforgeable `LiveEffectGateway` capability token.

export type RehearsalEffectMode = Exclude<StackEffectMode, 'live'>

declare const LIVE_GATEWAY_BRAND: unique symbol
declare const READ_ONLY_HOST_BRAND: unique symbol

const LIVE_GATEWAY_REGISTRY = new WeakSet<object>()
const READ_ONLY_HOST_REGISTRY = new WeakSet<object>()
const OFFLINE_MOCK_CLIENT_REGISTRY = new WeakSet<object>()
const STRIPPED_SHELL_CAPS = new WeakMap<object, ReadonlySet<string>>()

const SHELL_CAPABILITY_KEYS = [
  'openApp',
  'runUbe',
  'openFastPath',
  'openMessageCenter',
  'sendE1Email',
  'sendE1MeetingInvite',
] as const

function collectStrippedShellCaps(enterpriseOne: EnterpriseOne): ReadonlySet<string> {
  const stripped = new Set<string>()
  const record = enterpriseOne as unknown as Readonly<Record<string, unknown>>
  for (const key of SHELL_CAPABILITY_KEYS) {
    if (typeof record[key] === 'function') {
      stripped.add(key)
    }
  }
  return stripped
}

function shellCapabilityKeyForLabel(label: string): string | undefined {
  if (label.startsWith('openE1Ube')) {
    return 'runUbe'
  }
  if (label.startsWith('openFastPath')) {
    return 'openFastPath'
  }
  if (label.startsWith('openMessageCenter')) {
    return 'openMessageCenter'
  }
  if (label.startsWith('sendE1Email')) {
    return 'sendE1Email'
  }
  if (label.startsWith('sendE1MeetingInvite')) {
    return 'sendE1MeetingInvite'
  }
  if (label.startsWith('openE1App')) {
    return 'openApp'
  }
  return undefined
}

export interface LiveEffectGateway {
  readonly [LIVE_GATEWAY_BRAND]: true
  readonly ownerId: string
  readonly mode: 'live'
}

export interface ReadOnlyHost {
  readonly [READ_ONLY_HOST_BRAND]: true
  readonly isReadOnly: true
  readonly user: EnterpriseOne['user']
  readonly enterpriseOne: EnterpriseOne
}

export interface RehearsalRealm {
  readonly kind: 'rehearsal'
  readonly mode: RehearsalEffectMode
  readonly isWriteAllowed: false
  readonly liveGateway: undefined
  readonly blockMessage: (label: string) => string
}

export interface LiveRealm {
  readonly kind: 'live'
  readonly mode: 'live'
  readonly isWriteAllowed: true
  readonly liveGateway: LiveEffectGateway
}

export type EffectRealm = RehearsalRealm | LiveRealm

const REHEARSAL_LABELS: Readonly<Record<RehearsalEffectMode, string>> = {
  preview: 'Preview',
  simulation: 'Simulation',
  design: 'Design',
  'read-only': 'Read-only',
  demo: 'Demo',
}

/** Marks an in-memory offline sandbox `EnterpriseOne` mock so `simulation` mode stays isolated from live AIS. */
export function markOfflineMockEnterpriseOne<T extends EnterpriseOne>(enterpriseOne: T): T {
  OFFLINE_MOCK_CLIENT_REGISTRY.add(enterpriseOne)
  OFFLINE_MOCK_CLIENT_REGISTRY.add(enterpriseOne.client)
  return enterpriseOne
}

/** True ONLY for an in-memory offline mock explicitly registered by `markOfflineMockEnterpriseOne`. */
export function isOfflineMockEnterpriseOne(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  if (OFFLINE_MOCK_CLIENT_REGISTRY.has(value)) {
    return true
  }
  const client = (value as { readonly client?: unknown }).client
  return typeof client === 'object' && client !== null && OFFLINE_MOCK_CLIENT_REGISTRY.has(client)
}

/** Runtime capability check proving `value` is a genuine `LiveEffectGateway` minted for `'live'` mode. */
export function isLiveEffectGateway(value: unknown): value is LiveEffectGateway {
  return typeof value === 'object' && value !== null && LIVE_GATEWAY_REGISTRY.has(value)
}

/** Formats a clear operator explanation when a `RehearsalRealm` refuses a side effect. */
export function formatRehearsalBlockedMessage(
  mode: RehearsalEffectMode,
  label: string,
  hostPolicyMessage?: string,
): string {
  if (mode === 'read-only' && hostPolicyMessage !== undefined && hostPolicyMessage.trim() !== '') {
    return hostPolicyMessage
  }
  if (mode === 'preview') {
    return `Blocked (simulated): "${label}" was blocked in Preview mode; nothing was sent.`
  }
  return `Blocked (${REHEARSAL_LABELS[mode]} mode): "${label}" is disabled; nothing was sent.`
}

/**
 * Constructs the capability realm for `env`:
 * - `'live'` -> `LiveRealm` holding an unforgeable `LiveEffectGateway`
 * - any non-live mode -> `RehearsalRealm` with `liveGateway: undefined`
 */
export function createEffectRealm(
  env: Pick<StackRuntimeEnv, 'ownerId' | 'effectMode' | 'durabilityPolicyMessage'>,
): EffectRealm {
  if (env.effectMode === 'live') {
    const gateway = Object.freeze({
      ownerId: env.ownerId,
      mode: 'live' as const,
    }) as unknown as LiveEffectGateway
    LIVE_GATEWAY_REGISTRY.add(gateway)
    return Object.freeze({
      kind: 'live' as const,
      mode: 'live' as const,
      isWriteAllowed: true as const,
      liveGateway: gateway,
    })
  }
  const mode: RehearsalEffectMode = env.effectMode
  return Object.freeze({
    kind: 'rehearsal' as const,
    mode,
    isWriteAllowed: false as const,
    liveGateway: undefined,
    blockMessage: (label: string) =>
      formatRehearsalBlockedMessage(mode, label, env.durabilityPolicyMessage),
  })
}

/**
 * Capability gate verifying whether a given `(mode, intentKind, target)` may dispatch against
 * the supplied transport. Physical `print` ALWAYS requires `'live'`; `'preview'`, `'design'`,
 * `'read-only'`, `'demo'`, and live-transport `'simulation'` ALWAYS fail closed (`dispatch: 'not-sent'`).
 */
export function assertRealmPermitsEffect(options: {
  readonly mode: StackEffectMode
  readonly intentKind: DurableWriteIntent['kind']
  readonly label: string
  readonly hostPolicyMessage?: string | undefined
  readonly offlineMock?: boolean | undefined
}): void {
  const { mode, intentKind, label, hostPolicyMessage, offlineMock } = options
  if (mode === 'live') {
    return
  }
  if (intentKind === 'print') {
    throw new JdeConfigurationError(
      `Label printing is disabled in ${REHEARSAL_LABELS[mode]} mode; no label was sent to the printer.`,
      { domainCode: 'EFFECT_MODE_BLOCKED' },
    )
  }
  if (mode === 'simulation' && offlineMock === true) {
    return
  }
  throw new JdeConfigurationError(formatRehearsalBlockedMessage(mode, label, hostPolicyMessage), {
    domainCode: 'EFFECT_MODE_BLOCKED',
  })
}

/** Runtime verification that `value` is a genuine `ReadOnlyHost` membrane or its wrapped `EnterpriseOne`. */
export function isReadOnlyHost(value: unknown): boolean {
  return typeof value === 'object' && value !== null && READ_ONLY_HOST_REGISTRY.has(value)
}

export interface ReadOnlyHostMembraneOptions {
  readonly reason?: string | undefined
  readonly allowedReadOrchestrations?: ReadonlySet<string> | undefined
  readonly blockedBehavior?: 'throw' | 'simulated-error' | undefined
  readonly user?: EnterpriseOne['user'] | undefined
  readonly readCafeOneInterconnect?: EnterpriseOne['readCafeOneInterconnect'] | undefined
  /** Optional read-only interceptor layered strictly around the membrane's read-only client (never sees the raw base client). */
  readonly wrapReadOnlyClient?:
    | ((readOnlyClient: OrchestrationClient) => OrchestrationClient)
    | undefined
}

function simulatedPreviewBlockedReply(target: string): Record<string, unknown> {
  return {
    jde__status: 'ERROR',
    simulated: true,
    message: `Blocked (simulated): docked preview blocked live call to ${target} (read-only safety guard).`,
  }
}

function buildReadOnlyClientMembrane(
  baseClient: OrchestrationClient,
  options: ReadOnlyHostMembraneOptions,
  blocked: (op: string) => unknown,
): OrchestrationClient {
  const allowedReads = options.allowedReadOrchestrations
  const simulatedMode = options.blockedBehavior === 'simulated-error'
  const hasCallAis = typeof baseClient.callAISService === 'function'
  const baseDiscover = baseClient.discover?.bind(baseClient)
  const baseCapabilities = baseClient.capabilities?.bind(baseClient)
  const client: OrchestrationClient = {
    supportsDispatchBarrier: true as const,
    ...(baseClient.supportsOrchestrationVersion === true
      ? { supportsOrchestrationVersion: true as const }
      : {}),
    invoke: async (
      orchestration: string,
      payload: OrchestrationPayload,
      dispatchOptions?: OrchestrationDispatchOptions,
    ) => {
      const frozenOpts: OrchestrationDispatchOptions | undefined =
        dispatchOptions === undefined ? undefined : Object.freeze({ ...dispatchOptions })
      const modePermitted = simulatedMode
        ? frozenOpts?.mode !== 'mutation' && allowedReads !== undefined
        : frozenOpts?.mode === 'read'
      if (!modePermitted || (allowedReads !== undefined && !allowedReads.has(orchestration))) {
        return blocked(orchestration)
      }
      return baseClient.invoke(
        orchestration,
        payload,
        simulatedMode ? frozenOpts : { ...frozenOpts, mode: 'read' },
      )
    },
    ...(hasCallAis
      ? {
          callAISService: async (
            service: string,
            payload?: unknown,
            aisOptions?: AISServiceOptions,
          ) => {
            const frozenAisOpts: AISServiceOptions | undefined =
              aisOptions === undefined
                ? undefined
                : Object.freeze({
                    ...aisOptions,
                    ...(aisOptions.files !== undefined ? { files: [...aisOptions.files] } : {}),
                  })
            const sendsFiles = frozenAisOpts?.files !== undefined && frozenAisOpts.files.length > 0
            if (
              frozenAisOpts?.mode === 'mutation' ||
              sendsFiles ||
              !isReadOnlyAisServiceCall(service, payload)
            ) {
              return blocked(service)
            }
            return baseClient.callAISService?.(service, payload, {
              ...frozenAisOpts,
              mode: 'read',
            })
          },
        }
      : {}),
    ...(baseDiscover !== undefined ? { discover: () => baseDiscover() } : {}),
    ...(baseCapabilities !== undefined ? { capabilities: () => baseCapabilities() } : {}),
  }
  const rootSym = Symbol.for('rondo.rootOrchestrationClient')
  const rootClient = (baseClient as unknown as Record<symbol, unknown>)[rootSym] ?? baseClient
  Object.defineProperty(client, rootSym, { value: rootClient, enumerable: false })
  return Object.freeze(client)
}

/**
 * Wraps an `EnterpriseOne` handle into a frozen `ReadOnlyHost` membrane whose client permits ONLY
 * explicit read-only orchestration queries (`mode === 'read'`) and read-only AIS service calls.
 * Any mutation dispatch, unmodeled invoke, file upload, or shell write capability is structurally
 * absent or throws `JdeConfigurationError` (`dispatch: 'not-sent'`) with zero calls to the
 * underlying client.
 */
const ROOT_ORCHESTRATION_CLIENT_SYMBOL = Symbol.for('rondo.rootOrchestrationClient')

function attachRootOrchestrationClient(
  target: OrchestrationClient,
  source: OrchestrationClient,
): void {
  const rootClient =
    (source as unknown as Record<symbol, unknown>)[ROOT_ORCHESTRATION_CLIENT_SYMBOL] ?? source
  if (!(ROOT_ORCHESTRATION_CLIENT_SYMBOL in target) && Object.isExtensible(target)) {
    Object.defineProperty(target, ROOT_ORCHESTRATION_CLIENT_SYMBOL, {
      value: rootClient,
      enumerable: false,
    })
  }
}

export function createReadOnlyHostMembrane(
  enterpriseOne: EnterpriseOne,
  reasonOrOptions?: string | ReadOnlyHostMembraneOptions,
): ReadOnlyHost {
  const options: ReadOnlyHostMembraneOptions =
    typeof reasonOrOptions === 'string' ? { reason: reasonOrOptions } : (reasonOrOptions ?? {})
  const reason =
    options.reason ?? 'Read-only membrane blocks state-changing EnterpriseOne operations.'
  const blocked = (op: string): unknown => {
    if (options.blockedBehavior === 'simulated-error') {
      return simulatedPreviewBlockedReply(op)
    }
    throw new JdeConfigurationError(`${reason} Blocked "${op}"; nothing was sent.`, {
      domainCode: 'EFFECT_MODE_BLOCKED',
    })
  }
  const readOnlyClient = buildReadOnlyClientMembrane(enterpriseOne.client, options, blocked)
  const effectiveClient =
    options.wrapReadOnlyClient !== undefined
      ? options.wrapReadOnlyClient(readOnlyClient)
      : readOnlyClient
  attachRootOrchestrationClient(effectiveClient, enterpriseOne.client)
  const readCafeOne =
    options.readCafeOneInterconnect ?? enterpriseOne.readCafeOneInterconnect?.bind(enterpriseOne)
  const subscribeCafeOne = enterpriseOne.subscribeCafeOneInterconnect?.bind(enterpriseOne)
  const wrapped: EnterpriseOne = Object.freeze({
    user: Object.freeze({ ...(options.user ?? enterpriseOne.user) }),
    client: effectiveClient,
    ...(enterpriseOne.targetIdentity !== undefined
      ? { targetIdentity: enterpriseOne.targetIdentity }
      : {}),
    ...(readCafeOne !== undefined
      ? {
          readCafeOneInterconnect: (keyOrId: string, byDescription?: boolean) =>
            readCafeOne(keyOrId, byDescription),
        }
      : {}),
    ...(subscribeCafeOne !== undefined
      ? {
          subscribeCafeOneInterconnect: (
            listener: (params: Readonly<Record<string, string>>) => void,
          ) => subscribeCafeOne(listener),
        }
      : {}),
  })
  const membrane = Object.freeze({
    isReadOnly: true as const,
    user: wrapped.user,
    enterpriseOne: wrapped,
  }) as unknown as ReadOnlyHost
  READ_ONLY_HOST_REGISTRY.add(wrapped)
  READ_ONLY_HOST_REGISTRY.add(readOnlyClient)
  READ_ONLY_HOST_REGISTRY.add(effectiveClient)
  READ_ONLY_HOST_REGISTRY.add(membrane)
  STRIPPED_SHELL_CAPS.set(wrapped, collectStrippedShellCaps(enterpriseOne))
  return membrane
}

/**
 * Structural OCap boundary for `StackSession`: constructs the `EffectRealm` for `env` and,
 * whenever the realm is a `RehearsalRealm` backed by a non-mock host, wraps `enterpriseOne` in a
 * `ReadOnlyHost` membrane so no rehearsal session can ever retain a raw live write capability.
 */
export function enforceEffectRealmHost(
  env: Pick<StackRuntimeEnv, 'ownerId' | 'effectMode' | 'durabilityPolicyMessage'>,
  enterpriseOne: EnterpriseOne,
): EnterpriseOne {
  const realm = createEffectRealm(env)
  if (
    realm.kind === 'live' ||
    isOfflineMockEnterpriseOne(enterpriseOne) ||
    isReadOnlyHost(enterpriseOne)
  ) {
    return enterpriseOne
  }
  return createReadOnlyHostMembrane(enterpriseOne, {
    reason: realm.blockMessage('EnterpriseOne mutation'),
  }).enterpriseOne
}

/** True when a shell host action should be reported as blocked by a restricted `effectMode` (including when stripped by a `ReadOnlyHost` membrane). */
export function isShellActionBlockedByRealm(
  isRestrictedMode: boolean,
  hasHostCapability: boolean,
  enterpriseOne: unknown,
  label: string,
): boolean {
  if (!isRestrictedMode) {
    return false
  }
  if (hasHostCapability) {
    return true
  }
  const capKey = shellCapabilityKeyForLabel(label)
  if (capKey === undefined || typeof enterpriseOne !== 'object' || enterpriseOne === null) {
    return false
  }
  return STRIPPED_SHELL_CAPS.get(enterpriseOne)?.has(capKey) === true
}
