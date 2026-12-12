import * as React from 'react'
import { createElement as remixCreateElement, createRoot } from 'remix/component'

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

export interface PerspectiveComponentStoreDelegate {
  fireEvent(eventName: string, eventObject: Readonly<Record<string, unknown>>): void
}

export interface PerspectiveComponentStore {
  readonly delegate?: PerspectiveComponentStoreDelegate | undefined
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
}

export class E1StackPlayerBridge extends React.Component<
  PerspectiveComponentProps<E1StackPlayerProps>
> {
  readonly #hostRef = React.createRef<HTMLDivElement>()
  #remixRoot: RemixRoot | null = null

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
    this.#remixRoot?.dispose()
    this.#remixRoot = null
  }

  #syncRemix(): void {
    const root = this.#remixRoot
    if (root === null) {
      return
    }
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
            onWriteTag: (tagKey, value) => {
              delegate.fireEvent('writeTag', { tagKey, value })
            },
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

interface PerspectiveClientGlobal {
  readonly ComponentRegistry?: {
    register(meta: PerspectiveClientComponentMeta<E1StackPlayerProps>): void
  }
}

/** Registers `e1.stacks.player` with Ignition Perspective's browser `ComponentRegistry` when present. */
export function registerE1StackPlayerComponent(
  perspectiveClient?: PerspectiveClientGlobal,
): boolean {
  const target =
    perspectiveClient ??
    (globalThis as unknown as { readonly PerspectiveClient?: PerspectiveClientGlobal })
      .PerspectiveClient
  if (target?.ComponentRegistry === undefined) {
    return false
  }
  target.ComponentRegistry.register(new E1StackPlayerPerspectiveMeta())
  return true
}

registerE1StackPlayerComponent()
