/** @jsxImportSource react */
import { createElement, forwardRef, type ReactNode } from 'react'

// Lightweight Vitest-only React Native host-component shim.
// Real TypeScript type-checking (`vp check`) still validates against `react-native`'s real types;
// production Android builds use Expo Metro and the real `react-native` runtime.

type HostProps = Record<string, unknown> & { readonly children?: ReactNode }

function makeHost(name: string) {
  const Component = forwardRef<unknown, HostProps>(({ children, ...rest }, ref) =>
    createElement(name, { ...rest, ref }, children as ReactNode),
  )
  Component.displayName = name
  return Component
}

export const View = makeHost('View')
export const Text = makeHost('Text')
export const Image = makeHost('Image')
export const TextInput = makeHost('TextInput')
export const Pressable = makeHost('Pressable')
export const ScrollView = makeHost('ScrollView')
export const Switch = makeHost('Switch')
export const ActivityIndicator = makeHost('ActivityIndicator')
export const SafeAreaView = makeHost('SafeAreaView')

export const Modal = ({ visible = true, children, ...rest }: HostProps & { visible?: boolean }) =>
  visible ? createElement('Modal', rest, children) : null

export function FlatList<T>({
  data,
  renderItem,
  ListEmptyComponent,
  ...rest
}: {
  readonly data: readonly T[]
  readonly renderItem: (info: { item: T; index: number }) => ReactNode
  readonly ListEmptyComponent?: ReactNode
  readonly [key: string]: unknown
}) {
  if (data.length === 0) {
    return createElement('FlatList', rest, ListEmptyComponent ?? null)
  }
  return createElement(
    'FlatList',
    rest,
    data.map((item, index) => createElement(View, { key: index }, renderItem({ item, index }))),
  )
}

export const StyleSheet = {
  create<T extends Record<string, unknown>>(styles: T): T {
    return styles
  },
  flatten<T>(style: T): T {
    return style
  },
  hairlineWidth: 1,
}

export const Platform = {
  OS: 'android' as 'android' | 'ios' | 'web',
  select<T>(specifics: { android?: T; ios?: T; web?: T; default?: T }): T | undefined {
    return specifics.android ?? specifics.default
  },
}

export function useWindowDimensions() {
  return { width: 360, height: 640, scale: 2, fontScale: 1 }
}

const backListeners = new Set<() => boolean>()

export const BackHandler = {
  addEventListener(_event: 'hardwareBackPress', handler: () => boolean) {
    backListeners.add(handler)
    return {
      remove() {
        backListeners.delete(handler)
      },
    }
  },
  /** Test helper to simulate Android hardware Back press. */
  __emitBackPress(): boolean {
    for (const handler of [...backListeners].reverse()) {
      if (handler()) {
        return true
      }
    }
    return false
  },
}

export const Keyboard = {
  dismiss() {
    // no-op in test shim
  },
}

export const Vibration = {
  vibrate(_pattern?: number | readonly number[]) {
    // no-op in test shim
  },
  cancel() {
    // no-op in test shim
  },
}

const deviceListeners = new Map<string, Set<(payload: unknown) => void>>()

export const DeviceEventEmitter = {
  addListener(eventName: string, listener: (payload: unknown) => void) {
    let bucket = deviceListeners.get(eventName)
    if (bucket === undefined) {
      bucket = new Set()
      deviceListeners.set(eventName, bucket)
    }
    bucket.add(listener)
    return {
      remove() {
        bucket.delete(listener)
      },
    }
  },
  emit(eventName: string, payload: unknown) {
    const bucket = deviceListeners.get(eventName)
    if (bucket === undefined) {
      return
    }
    for (const listener of Array.from(bucket)) {
      listener(payload)
    }
  },
}

export const NativeModules: Record<string, unknown> = {}
