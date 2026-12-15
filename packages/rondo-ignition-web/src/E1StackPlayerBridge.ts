import * as React from 'react'
import { createElement as remixCreateElement, createRoot } from 'remix/component'

import type { TagWriteResult } from '@tamesystems/rondo-stacks/core'

import {
  IgnitionStackHost,
  type E1StackPlayerProps,
  type IgnitionComponentEventName,
  type IgnitionEventEmitter,
} from './IgnitionStackHost.tsx'
import type { PerspectiveTagInputMap } from './runtime-env.ts'

// Thin React mount shell conforming to `@inductiveautomation/perspective-client`'s component contract.
// Quarantines React strictly to this mount boundary while hosting Remix 3 `<StackRenderer>` unchanged.

export interface PerspectiveComponentEvents {
  fireEvent(eventName: string, eventObject: Readonly<Record<string, unknown>>): void
}

type TagWriteEventObject = Readonly<Record<string, unknown>>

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
  if (eventName === 'onTagWriteResult' && payload['ok'] === true) {
    return { status: 'confirmed' }
  }
  if (eventName === 'onTagWriteRejected' || payload['ok'] === false) {
    return {
      status: 'rejected',
      message: reason || 'Ignition Gateway refused the tag write.',
    }
  }
  return {
    status: 'uncertain',
    message: reason || 'Ignition Gateway returned an unrecognized tag write result.',
  }
}

const GATEWAY_TAG_WRITE_TIMEOUT_MS = 15_000

interface PendingTagWrite {
  readonly tagKey: string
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

class LocalPerspectiveComponentStoreDelegate implements PerspectiveComponentStoreDelegate {
  constructor(_component: PerspectiveComponentStore) {}

  fireEvent(_eventName: string, _eventObject: TagWriteEventObject): void {}

  handleEvent(_eventName: string, _eventObject: TagWriteEventObject): void {}
}

function perspectiveClientGlobal(): PerspectiveClientGlobal | undefined {
  return (globalThis as unknown as { readonly PerspectiveClient?: PerspectiveClientGlobal })
    .PerspectiveClient
}

function createE1StackPlayerStoreDelegate(
  component: PerspectiveComponentStore,
): E1StackPlayerStoreDelegate {
  const Base =
    perspectiveClientGlobal()?.ComponentStoreDelegate ?? LocalPerspectiveComponentStoreDelegate
  const baseHandleEvent = (Base.prototype as Partial<PerspectiveComponentStoreDelegate>).handleEvent
  class E1StackPlayerStoreDelegateImpl extends Base implements E1StackPlayerStoreDelegate {
    #resultHandler: TagWriteResultHandler | undefined

    setTagWriteResultHandler(handler: TagWriteResultHandler | undefined): void {
      this.#resultHandler = handler
    }

    override handleEvent(eventName: string, eventObject: TagWriteEventObject): void {
      if (eventName === 'onTagWriteResult' || eventName === 'onTagWriteRejected') {
        this.#resultHandler?.(eventName, eventObject)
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
      gatewayConnected: typeof rawConnected === 'boolean' ? rawConnected : true,
      tagInputs: readTagInputMap(tree),
    }
  }

  createDelegate(component: PerspectiveComponentStore): E1StackPlayerStoreDelegate {
    return createE1StackPlayerStoreDelegate(component)
  }
}

export class E1StackPlayerBridge extends React.Component<
  PerspectiveComponentProps<E1StackPlayerProps>
> {
  readonly #hostRef = React.createRef<HTMLDivElement>()
  #remixRoot: RemixRoot | null = null
  #handlerDelegate: E1StackPlayerStoreDelegate | undefined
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
    }
  }

  #detachDelegateHandler(): void {
    this.#handlerDelegate?.setTagWriteResultHandler(undefined)
    this.#handlerDelegate = undefined
  }

  #handleInboundEvent(eventName: string, payload: TagWriteEventObject): void {
    const result = parseTagWriteEvent(eventName, payload)
    if (result === undefined) {
      return
    }
    const requestId = typeof payload['requestId'] === 'string' ? payload['requestId'] : ''
    if (requestId === '' || !this.#pendingTagWrites.has(requestId)) {
      return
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

  writeTag(tagKey: string, value: unknown): Promise<TagWriteResult> {
    return this.#requestGatewayTagWrite(tagKey, value)
  }

  #requestGatewayTagWrite(tagKey: string, value: unknown): Promise<TagWriteResult> {
    const delegate = this.props.store?.delegate
    if (delegate === undefined) {
      return Promise.resolve({
        status: 'rejected',
        message: `Ignition ComponentModelDelegate writeTag handler is not connected for tag "${tagKey}".`,
      })
    }
    this.#tagWriteSeq += 1
    const requestId = `tagw-${this.#tagWriteSeq}-${Date.now().toString(36)}`
    return new Promise<TagWriteResult>((resolve) => {
      const timer = setTimeout(() => {
        this.#settlePendingTagWrite(requestId, {
          status: 'uncertain',
          message: `Ignition Gateway did not return a tag write result for "${tagKey}" within ${GATEWAY_TAG_WRITE_TIMEOUT_MS} ms. Verify the tag value before retrying.`,
        })
      }, GATEWAY_TAG_WRITE_TIMEOUT_MS)
      this.#pendingTagWrites.set(requestId, { tagKey, resolve, timer })
      try {
        delegate.fireEvent('writeTag', { tagKey, value, requestId })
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
    this.#syncDelegateHandler()
    const emitEvent: IgnitionEventEmitter | undefined = this.props.componentEvents
      ? (eventName, payload) => {
          this.props.componentEvents?.fireEvent(eventName, payload)
        }
      : undefined
    const delegate = this.props.store?.delegate
    const playerProps: E1StackPlayerProps =
      this.props.props.onWriteTag === undefined && delegate !== undefined
        ? {
            ...this.props.props,
            onWriteTag: (tagKey, value) => this.writeTag(tagKey, value),
          }
        : this.props.props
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
