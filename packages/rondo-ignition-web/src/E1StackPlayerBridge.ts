import * as React from 'react'
import { createElement as remixCreateElement, createRoot } from 'remix/component'

import type { TagWriteResult } from '@tamesystems/rondo-stacks/core'

import type { HeartbeatSample, ServerTagReading } from './gateway-cps-coordinator.ts'
import {
  IgnitionStackHost,
  type E1StackPlayerProps,
  type IgnitionComponentEventName,
  type IgnitionEventEmitter,
} from './IgnitionStackHost.tsx'
import type { PerspectiveTagBridge, PerspectiveTagInputMap } from './runtime-env.ts'

// Thin React mount shell conforming to `@inductiveautomation/perspective-client`'s component contract.
// Quarantines React strictly to this mount boundary while hosting Remix 3 `<StackRenderer>` unchanged.

export interface PerspectiveComponentEvents {
  fireEvent(eventName: string, eventObject: Readonly<Record<string, unknown>>): void
}

type TagWriteEventObject = Readonly<Record<string, unknown>>

function classifyTagWriteStatus(
  eventName: string,
  payload: TagWriteEventObject,
): 'confirmed' | 'rejected' | 'uncertain' {
  const explicitStatus = typeof payload['status'] === 'string' ? payload['status'].trim() : ''
  if (explicitStatus === 'uncertain') {
    return 'uncertain'
  }
  if (
    eventName === 'onTagWriteResult' &&
    (payload['ok'] === true || explicitStatus === 'confirmed')
  ) {
    return 'confirmed'
  }
  if (
    eventName === 'onTagWriteRejected' ||
    payload['ok'] === false ||
    explicitStatus === 'rejected'
  ) {
    return 'rejected'
  }
  return 'uncertain'
}

function parseTagWriteEvent(
  eventName: string,
  payload: TagWriteEventObject,
): TagWriteResult | undefined {
  if (eventName !== 'onTagWriteResult' && eventName !== 'onTagWriteRejected') {
    return undefined
  }
  if (typeof payload !== 'object' || payload === null) {
    return undefined
  }
  const reason = typeof payload['reason'] === 'string' ? payload['reason'].trim() : ''
  const status = classifyTagWriteStatus(eventName, payload)
  if (status === 'confirmed') {
    return { status: 'confirmed' }
  }
  if (status === 'rejected') {
    return {
      status: 'rejected',
      message: reason || 'Ignition Gateway refused the tag write.',
    }
  }
  return {
    status: 'uncertain',
    message:
      reason ||
      'Ignition Gateway could not confirm whether the PLC tag write applied; verify at the PLC before retrying.',
  }
}

const GATEWAY_TAG_WRITE_TIMEOUT_MS = 15_000

interface PendingTagWrite {
  readonly tagKey: string
  readonly stationKey: string
  readonly stationFenceGeneration?: number | undefined
  readonly clearStationFenceRef: (() => void) | undefined
  readonly resolve: (result: TagWriteResult) => void
  readonly timer: ReturnType<typeof setTimeout>
}

export interface PerspectiveComponentStoreDelegate {
  fireEvent(eventName: string, eventObject: TagWriteEventObject): void
  handleEvent(eventName: string, eventObject: TagWriteEventObject): void
}

type TagWriteResultHandler = (eventName: string, eventObject: TagWriteEventObject) => void

export interface E1StackPlayerStoreDelegate extends PerspectiveComponentStoreDelegate {
  setTagWriteResultHandler(handler: TagWriteResultHandler | undefined): void
  setSessionIdentityHandler?(handler: ((identity: TagWriteEventObject) => void) | undefined): void
  setServerTagSnapshotHandler?(handler: ((snapshot: TagWriteEventObject) => void) | undefined): void
}

export interface PerspectiveComponentStore {
  readonly delegate?: PerspectiveComponentStoreDelegate | undefined
}

type PerspectiveComponentStoreDelegateConstructor = new (
  component: PerspectiveComponentStore,
) => PerspectiveComponentStoreDelegate

// Minimal perspective-client shim for the browser SDK names used here (the
// `@inductiveautomation/perspective-client` package is externalized to the `PerspectiveClient`
// global in vite.config.ts and has no vendored typings). `ComponentMeta.createDelegate(component)`
// returns a `ComponentStoreDelegate`; Gateway `ComponentModelDelegate.fireEvent(name, payload)`
// arrives on its `handleEvent(name, payload)`, and outbound events go through its `fireEvent`.
interface PerspectiveClientGlobal {
  readonly ComponentRegistry?: {
    register(meta: PerspectiveClientComponentMeta<E1StackPlayerProps>): void
  }
  readonly ComponentStoreDelegate?: PerspectiveComponentStoreDelegateConstructor
}

const COMPONENT_STORE_DELEGATE_UNAVAILABLE_MESSAGE =
  'Perspective client ComponentStoreDelegate is unavailable; E1 Stack Player cannot send or confirm tag writes.'

function perspectiveClientGlobal(): PerspectiveClientGlobal | undefined {
  return (globalThis as unknown as { readonly PerspectiveClient?: PerspectiveClientGlobal })
    .PerspectiveClient
}

function createE1StackPlayerStoreDelegate(
  component: PerspectiveComponentStore,
): E1StackPlayerStoreDelegate {
  const Base = perspectiveClientGlobal()?.ComponentStoreDelegate
  if (typeof Base !== 'function') {
    throw new Error(COMPONENT_STORE_DELEGATE_UNAVAILABLE_MESSAGE)
  }
  const baseHandleEvent = (Base.prototype as Partial<PerspectiveComponentStoreDelegate>).handleEvent
  class E1StackPlayerStoreDelegateImpl extends Base implements E1StackPlayerStoreDelegate {
    #resultHandler: TagWriteResultHandler | undefined
    #identityHandler: ((identity: TagWriteEventObject) => void) | undefined
    #snapshotHandler: ((snapshot: TagWriteEventObject) => void) | undefined

    setTagWriteResultHandler(handler: TagWriteResultHandler | undefined): void {
      this.#resultHandler = handler
    }

    setSessionIdentityHandler(
      handler: ((identity: TagWriteEventObject) => void) | undefined,
    ): void {
      this.#identityHandler = handler
    }

    setServerTagSnapshotHandler(
      handler: ((snapshot: TagWriteEventObject) => void) | undefined,
    ): void {
      this.#snapshotHandler = handler
    }

    override handleEvent(eventName: string, eventObject: TagWriteEventObject): void {
      if (eventName === 'onTagWriteResult' || eventName === 'onTagWriteRejected') {
        this.#resultHandler?.(eventName, eventObject)
        return
      }
      if (eventName === 'onSessionIdentity') {
        this.#identityHandler?.(eventObject)
        return
      }
      if (eventName === 'onServerTagSnapshot') {
        this.#snapshotHandler?.(eventObject)
        return
      }
      if (typeof baseHandleEvent === 'function') {
        baseHandleEvent.call(this, eventName, eventObject)
      }
    }
  }
  return new E1StackPlayerStoreDelegateImpl(component)
}

function isE1StackPlayerStoreDelegate(
  delegate: PerspectiveComponentStoreDelegate,
): delegate is E1StackPlayerStoreDelegate {
  const candidate = delegate as Partial<E1StackPlayerStoreDelegate>
  return typeof candidate.setTagWriteResultHandler === 'function'
}

export interface PerspectivePropertyTree {
  read(path?: string): unknown
  readString(path: string, defaultValue?: string): string
  readBoolean?(path: string, defaultValue?: boolean): boolean
}

export interface PerspectiveComponentProps<P> {
  readonly props: P
  readonly emit: () => Record<string, unknown>
  readonly store?: PerspectiveComponentStore | undefined
  readonly componentEvents?: PerspectiveComponentEvents | undefined
}

export interface PerspectiveComponentMeta {
  readonly componentType: string
  readonly paletteGroup: string
  readonly paletteLabel: string
  readonly defaultSize: { readonly width: number; readonly height: number }
  readonly supportedEvents: readonly IgnitionComponentEventName[]
}

export interface PerspectiveClientComponentMeta<P> {
  getComponentType(): string
  getViewComponent(): React.ComponentType<PerspectiveComponentProps<P>>
  getDefaultSize(): { readonly width: number; readonly height: number }
  getPropsReducer(tree: PerspectivePropertyTree): P
  createDelegate(component: PerspectiveComponentStore): PerspectiveComponentStoreDelegate
}

export const E1_STACK_PLAYER_META: PerspectiveComponentMeta = {
  componentType: 'e1.stacks.player',
  paletteGroup: 'JD Edwards',
  paletteLabel: 'E1 Stack Player',
  defaultSize: { width: 1024, height: 720 },
  supportedEvents: [
    'onMutationSuccess',
    'onMutationFailure',
    'onMutationUnconfirmed',
    'onCardChanged',
  ],
}

type RemixRoot = ReturnType<typeof createRoot>

function readOptionalString(tree: PerspectivePropertyTree, key: string): string | undefined {
  const raw = tree.read(key)
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined
}

function readTagInputMap(tree: PerspectivePropertyTree): PerspectiveTagInputMap | undefined {
  const raw = tree.read('tagInputs')
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined
  }
  return raw as PerspectiveTagInputMap
}

function readPlayerViewport(
  tree: PerspectivePropertyTree,
): E1StackPlayerProps['viewport'] | undefined {
  const raw = readOptionalString(tree, 'viewport')
  if (raw === 'desktop' || raw === 'handheld' || raw === 'hmi') {
    return raw
  }
  return 'hmi'
}

function readPlayerMode(tree: PerspectivePropertyTree): E1StackPlayerProps['mode'] {
  return readOptionalString(tree, 'mode') === 'catalog' ? 'catalog' : 'baked'
}

function readPerspectiveUser(tree: PerspectivePropertyTree): E1StackPlayerProps['user'] {
  const raw = tree.read('user')
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined
  }
  const rec = raw as Record<string, unknown>
  const userId = typeof rec['userId'] === 'string' ? rec['userId'].trim() : ''
  const environment = typeof rec['environment'] === 'string' ? rec['environment'].trim() : undefined
  const role = typeof rec['role'] === 'string' ? rec['role'].trim() : undefined
  if (userId === '' && environment === undefined && role === undefined) {
    return undefined
  }
  return {
    userId,
    ...(environment ? { environment } : {}),
    ...(role ? { role } : {}),
  }
}

function readPerspectiveRoles(tree: PerspectivePropertyTree): readonly string[] | undefined {
  const raw = tree.read('roles')
  if (!Array.isArray(raw)) {
    return undefined
  }
  return raw.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
}

/** Perspective `ComponentMeta` implementation registered in `PerspectiveClient.ComponentRegistry`. */
export class E1StackPlayerPerspectiveMeta implements PerspectiveClientComponentMeta<E1StackPlayerProps> {
  getComponentType(): string {
    return E1_STACK_PLAYER_META.componentType
  }

  getViewComponent(): React.ComponentType<PerspectiveComponentProps<E1StackPlayerProps>> {
    return E1StackPlayerBridge
  }

  getDefaultSize(): { readonly width: number; readonly height: number } {
    return E1_STACK_PLAYER_META.defaultSize
  }

  getPropsReducer(tree: PerspectivePropertyTree): E1StackPlayerProps {
    const rawBaked = tree.read('bakedSpec')
    const rawConnected = tree.read('gatewayConnected')
    return {
      mode: readPlayerMode(tree),
      stackId: readOptionalString(tree, 'stackId'),
      bakedSpec:
        typeof rawBaked === 'string' || (typeof rawBaked === 'object' && rawBaked !== null)
          ? (rawBaked as E1StackPlayerProps['bakedSpec'])
          : undefined,
      viewport: readPlayerViewport(tree),
      theme: readOptionalString(tree, 'theme'),
      connectionProfile: readOptionalString(tree, 'connectionProfile') ?? 'default',
      stationKey: readOptionalString(tree, 'stationKey'),
      basePath: readOptionalString(tree, 'basePath') ?? '/data/e1-stacks',
      user: readPerspectiveUser(tree),
      roles: readPerspectiveRoles(tree),
      gatewayConnected: typeof rawConnected === 'boolean' ? rawConnected : true,
      tagInputs: readTagInputMap(tree),
    }
  }

  createDelegate(component: PerspectiveComponentStore): E1StackPlayerStoreDelegate {
    return createE1StackPlayerStoreDelegate(component)
  }
}

interface ParsedServerSnapshot {
  readonly currentHeartbeat: HeartbeatSample
  readonly maxHeartbeatAgeMs: number
  readonly serverTags: Readonly<Record<string, ServerTagReading>>
}

const VALID_SERVER_TAG_QUALITIES = new Set<ServerTagReading['quality']>([
  'good',
  'bad',
  'stale',
  'uncertain',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseHeartbeatSample(raw: unknown): HeartbeatSample | undefined {
  if (!isPlainRecord(raw)) {
    return undefined
  }
  const counter = raw['counter']
  const observedAtMs = raw['observedAtMs']
  if (
    typeof counter !== 'number' ||
    typeof observedAtMs !== 'number' ||
    !Number.isFinite(counter) ||
    !Number.isFinite(observedAtMs)
  ) {
    return undefined
  }
  return { counter, observedAtMs }
}

function parseServerTagReadings(raw: unknown): Record<string, ServerTagReading> | undefined {
  if (!isPlainRecord(raw)) {
    return undefined
  }
  const out: Record<string, ServerTagReading> = {}
  for (const [key, entry] of Object.entries(raw)) {
    if (!isPlainRecord(entry)) {
      continue
    }
    const q = entry['quality']
    const quality: ServerTagReading['quality'] =
      typeof q === 'string' && VALID_SERVER_TAG_QUALITIES.has(q as ServerTagReading['quality'])
        ? (q as ServerTagReading['quality'])
        : 'uncertain'
    out[key] = { value: entry['value'], quality }
  }
  return out
}

function parseServerTagSnapshotEvent(
  payload: TagWriteEventObject,
): ParsedServerSnapshot | undefined {
  const currentHeartbeat = parseHeartbeatSample(payload['currentHeartbeat'])
  const serverTags = parseServerTagReadings(payload['serverTags'])
  if (currentHeartbeat === undefined || serverTags === undefined) {
    return undefined
  }
  const rawMax = payload['maxHeartbeatAgeMs']
  const maxHeartbeatAgeMs = typeof rawMax === 'number' && rawMax > 0 ? rawMax : 10_000
  return { currentHeartbeat, maxHeartbeatAgeMs, serverTags }
}

export class E1StackPlayerBridge extends React.Component<
  PerspectiveComponentProps<E1StackPlayerProps>
> {
  readonly #hostRef = React.createRef<HTMLDivElement>()
  #remixRoot: RemixRoot | null = null
  #handlerDelegate: E1StackPlayerStoreDelegate | undefined
  #sessionIdentity: E1StackPlayerProps['user']
  #perspectiveSessionToken: string | undefined
  #previousHeartbeat: HeartbeatSample | undefined
  #latestServerSnapshot: ParsedServerSnapshot | undefined
  #stationFenceGeneration: number | undefined
  #lastStationKey: string | undefined
  #acquireStationFence: (() => Promise<number | undefined>) | undefined
  #clearStationFence: (() => void) | undefined
  #pendingTagWrites = new Map<string, PendingTagWrite>()
  #tagWriteSeq = 0

  override componentDidMount(): void {
    const el = this.#hostRef.current
    if (el === null) {
      return
    }
    this.#remixRoot = createRoot(el)
    this.#syncRemix()
  }

  override componentDidUpdate(): void {
    this.#syncRemix()
  }

  override componentWillUnmount(): void {
    this.#detachDelegateHandler()
    for (const [requestId, pending] of this.#pendingTagWrites) {
      this.#settlePendingTagWrite(requestId, {
        status: 'uncertain',
        message: `Perspective component unmounted before the Gateway answered the write for tag "${pending.tagKey}".`,
      })
    }
    this.#pendingTagWrites.clear()
    this.#remixRoot?.dispose()
    this.#remixRoot = null
  }

  #syncDelegateHandler(): void {
    const delegate = this.props.store?.delegate
    if (delegate === this.#handlerDelegate) {
      return
    }
    this.#detachDelegateHandler()
    if (delegate !== undefined && isE1StackPlayerStoreDelegate(delegate)) {
      this.#handlerDelegate = delegate
      delegate.setTagWriteResultHandler((eventName, eventObject) => {
        this.#handleInboundEvent(eventName, eventObject)
      })
      delegate.setSessionIdentityHandler?.((identity) => {
        this.#handleSessionIdentity(identity)
      })
      delegate.setServerTagSnapshotHandler?.((snapshot) => {
        const parsed = parseServerTagSnapshotEvent(snapshot)
        if (parsed !== undefined) {
          if (this.#latestServerSnapshot !== undefined) {
            this.#previousHeartbeat = this.#latestServerSnapshot.currentHeartbeat
          }
          this.#latestServerSnapshot = parsed
          this.#syncRemix()
        }
      })
    }
  }

  #detachDelegateHandler(): void {
    this.#handlerDelegate?.setTagWriteResultHandler(undefined)
    this.#handlerDelegate?.setSessionIdentityHandler?.(undefined)
    this.#handlerDelegate?.setServerTagSnapshotHandler?.(undefined)
    this.#handlerDelegate = undefined
  }

  #buildSnapshotGuardInput(): Parameters<PerspectiveTagBridge['verifySnapshot']>[0] | undefined {
    const latest = this.#latestServerSnapshot
    if (latest === undefined) {
      return undefined
    }
    return {
      previousHeartbeat: this.#previousHeartbeat,
      currentHeartbeat: latest.currentHeartbeat,
      maxHeartbeatAgeMs: latest.maxHeartbeatAgeMs,
      nowMs: Date.now(),
      serverTags: latest.serverTags,
    }
  }

  #handleSessionIdentity(identity: TagWriteEventObject): void {
    const readStr = (key: string): string =>
      typeof identity[key] === 'string' ? identity[key].trim() : ''
    const userId = readStr('userId')
    const environment = readStr('environment') || undefined
    const role = readStr('role') || undefined
    const token = readStr('perspectiveSessionToken')
    let changed = false
    if (token !== '' && token !== this.#perspectiveSessionToken) {
      this.#perspectiveSessionToken = token
      this.#stationFenceGeneration = undefined
      this.#clearStationFence?.()
      changed = true
    }
    if (userId !== '' || environment !== undefined || role !== undefined) {
      this.#sessionIdentity = {
        userId,
        ...(environment !== undefined ? { environment } : {}),
        ...(role !== undefined ? { role } : {}),
      }
      changed = true
    }
    if (changed) {
      this.#syncRemix()
    }
  }

  #isCurrentStaleFenceRejection(pending: PendingTagWrite, result: TagWriteResult): boolean {
    if (result.status !== 'rejected' || result.message === undefined) {
      return false
    }
    if (!/STALE_FENCE_TOKEN|station fence/i.test(result.message)) {
      return false
    }
    const currentStationKey = this.props.props.stationKey?.trim() || 'hmi-station'
    return (
      pending.stationKey === currentStationKey &&
      pending.clearStationFenceRef === this.#clearStationFence &&
      pending.stationFenceGeneration !== undefined &&
      this.#stationFenceGeneration === pending.stationFenceGeneration
    )
  }

  #handleInboundEvent(eventName: string, payload: TagWriteEventObject): void {
    const result = parseTagWriteEvent(eventName, payload)
    if (result === undefined) {
      return
    }
    const requestId = typeof payload['requestId'] === 'string' ? payload['requestId'] : ''
    const pending = requestId !== '' ? this.#pendingTagWrites.get(requestId) : undefined
    if (pending === undefined) {
      return
    }
    if (this.#isCurrentStaleFenceRejection(pending, result)) {
      this.#stationFenceGeneration = undefined
      this.#clearStationFence?.()
    }
    this.#settlePendingTagWrite(requestId, result)
  }

  #settlePendingTagWrite(requestId: string, result: TagWriteResult): void {
    const pending = this.#pendingTagWrites.get(requestId)
    if (pending === undefined) {
      return
    }
    clearTimeout(pending.timer)
    this.#pendingTagWrites.delete(requestId)
    pending.resolve(result)
  }

  writeTag(
    tagKey: string,
    value: unknown,
    context?: { readonly scopeKey: string; readonly attemptId: string },
  ): Promise<TagWriteResult> {
    return this.#requestGatewayTagWrite(tagKey, value, context)
  }

  #currentStationKey(): string {
    return this.props.props.stationKey?.trim() || 'hmi-station'
  }

  #isSameStationBinding(
    startStationKey: string,
    startClearStationFenceRef: (() => void) | undefined,
  ): boolean {
    return (
      this.#currentStationKey() === startStationKey &&
      this.#clearStationFence === startClearStationFenceRef
    )
  }

  async #ensureTagWriteStationFence(
    tagKey: string,
    startStationKey: string,
    startClearStationFenceRef: (() => void) | undefined,
  ): Promise<
    | { readonly ok: true; readonly generation: number | undefined }
    | { readonly ok: false; readonly result: TagWriteResult }
  > {
    if (this.#acquireStationFence === undefined) {
      return { ok: true, generation: this.#stationFenceGeneration }
    }
    const tokenBeforeAcquire = this.#perspectiveSessionToken
    try {
      const generation = await this.#acquireStationFence()
      const sameStation = this.#isSameStationBinding(startStationKey, startClearStationFenceRef)
      if (!sameStation || this.#perspectiveSessionToken !== tokenBeforeAcquire) {
        if (sameStation) {
          this.#stationFenceGeneration = undefined
        }
        return {
          ok: false,
          result: {
            status: 'rejected',
            message: `Station or Perspective session changed while acquiring station fence for "${tagKey}"; retry required.`,
          },
        }
      }
      if (generation !== undefined && generation > 0) {
        this.#stationFenceGeneration = generation
      }
      return { ok: true, generation }
    } catch (caught: unknown) {
      if (this.#isSameStationBinding(startStationKey, startClearStationFenceRef)) {
        this.#stationFenceGeneration = undefined
      }
      return {
        ok: false,
        result: {
          status: 'rejected',
          message: `Could not acquire Gateway station fence before writing tag "${tagKey}": ${caught instanceof Error ? caught.message : String(caught)}`,
        },
      }
    }
  }

  #buildTagWriteIds(
    tagKey: string,
    context?: { readonly scopeKey: string; readonly attemptId: string },
  ) {
    this.#tagWriteSeq += 1
    const suffix = `${this.#tagWriteSeq}-${Date.now().toString(36)}`
    const requestId = `tagw-${suffix}`
    const stackScope = this.props.props.stackId?.trim() || 'hmi'
    return {
      requestId,
      scopeKey: context?.scopeKey?.trim() || `plc-tag:${stackScope}:${tagKey}`,
      attemptId: context?.attemptId?.trim() || requestId,
      ackSeqId: `ack-${suffix}`,
    }
  }

  async #requestGatewayTagWrite(
    tagKey: string,
    value: unknown,
    context?: { readonly scopeKey: string; readonly attemptId: string },
  ): Promise<TagWriteResult> {
    const delegate = this.props.store?.delegate
    if (delegate === undefined) {
      return { status: 'rejected', message: COMPONENT_STORE_DELEGATE_UNAVAILABLE_MESSAGE }
    }
    const stationKey = this.#currentStationKey()
    const clearStationFenceRef = this.#clearStationFence
    const fenced = await this.#ensureTagWriteStationFence(tagKey, stationKey, clearStationFenceRef)
    if (!fenced.ok) {
      return fenced.result
    }
    const stationFenceGeneration = fenced.generation
    const { requestId, scopeKey, attemptId, ackSeqId } = this.#buildTagWriteIds(tagKey, context)
    return new Promise<TagWriteResult>((resolve) => {
      const timer = setTimeout(() => {
        this.#settlePendingTagWrite(requestId, {
          status: 'uncertain',
          message: `Ignition Gateway did not return a tag write result for "${tagKey}" within ${GATEWAY_TAG_WRITE_TIMEOUT_MS} ms. Verify the tag value before retrying.`,
        })
      }, GATEWAY_TAG_WRITE_TIMEOUT_MS)
      this.#pendingTagWrites.set(requestId, {
        tagKey,
        stationKey,
        stationFenceGeneration,
        clearStationFenceRef,
        resolve,
        timer,
      })
      try {
        delegate.fireEvent('writeTag', {
          tagKey,
          value,
          requestId,
          scopeKey,
          attemptId,
          ackSeqId,
          ...(stationFenceGeneration !== undefined && stationFenceGeneration > 0
            ? { stationFenceGeneration }
            : {}),
        })
      } catch (caught: unknown) {
        this.#settlePendingTagWrite(requestId, {
          status: 'rejected',
          message: `Could not send tag write to Ignition Gateway: ${caught instanceof Error ? caught.message : String(caught)}`,
        })
      }
    })
  }

  #syncRemix(): void {
    const root = this.#remixRoot
    if (root === null) {
      return
    }
    const nextStationKey = this.#currentStationKey()
    if (this.#lastStationKey !== undefined && this.#lastStationKey !== nextStationKey) {
      this.#stationFenceGeneration = undefined
    }
    this.#lastStationKey = nextStationKey
    this.#syncDelegateHandler()
    const emitEvent: IgnitionEventEmitter | undefined = this.props.componentEvents
      ? (eventName, payload) => {
          this.props.componentEvents?.fireEvent(eventName, payload)
        }
      : undefined
    const mergedUser = this.props.props.user ?? this.#sessionIdentity
    const playerProps: E1StackPlayerProps = {
      ...this.props.props,
      ...(mergedUser !== undefined ? { user: mergedUser } : {}),
      ...(this.props.props.perspectiveSessionToken === undefined
        ? { perspectiveSessionToken: () => this.#perspectiveSessionToken }
        : {}),
      onStationFenceAcquired: (gen) => {
        this.#stationFenceGeneration = gen
        this.props.props.onStationFenceAcquired?.(gen)
      },
      registerAcquireStationFence: (acquire) => {
        this.#acquireStationFence = acquire
        this.props.props.registerAcquireStationFence?.(acquire)
      },
      registerClearStationFence: (clear) => {
        this.#clearStationFence = clear
        this.props.props.registerClearStationFence?.(clear)
      },
      ...(this.props.props.snapshotGuardInput === undefined &&
      this.#latestServerSnapshot !== undefined
        ? { snapshotGuardInput: () => this.#buildSnapshotGuardInput() }
        : {}),
      ...(this.props.props.onWriteTag === undefined
        ? {
            onWriteTag: (
              tagKey: string,
              value: unknown,
              context?: { readonly scopeKey: string; readonly attemptId: string },
            ) => this.#requestGatewayTagWrite(tagKey, value, context),
          }
        : {}),
    }
    root.render(
      remixCreateElement(IgnitionStackHost, {
        playerProps,
        emitEvent,
      }),
    )
    root.flush()
  }

  override render(): React.ReactNode {
    return React.createElement('div', {
      ...this.props.emit(),
      'data-e1-ignition-host': 'true',
      ref: this.#hostRef,
    })
  }
}

/** Registers `e1.stacks.player` with Ignition Perspective's browser `ComponentRegistry` when present. */
export function registerE1StackPlayerComponent(
  perspectiveClient?: PerspectiveClientGlobal,
): boolean {
  const target = perspectiveClient ?? perspectiveClientGlobal()
  if (target?.ComponentRegistry === undefined) {
    return false
  }
  target.ComponentRegistry.register(new E1StackPlayerPerspectiveMeta())
  return true
}

registerE1StackPlayerComponent()
