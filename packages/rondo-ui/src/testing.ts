// Test-only helpers for Rondo UI tests. Never import this module from production code.

export interface LedgerListener {
  readonly type: string
  readonly capture: boolean
}

export interface DragResourceLedger {
  /** Window listeners currently registered while the ledger is installed. */
  readonly listeners: readonly LedgerListener[]
  readonly pendingTimeouts: number
  readonly pendingFrames: number
  /** Off-screen sampler probes currently attached to the document. */
  readonly pendingProbes: number
  listenerCount(type?: string): number
  probeCount(): number
  restore(): void
}

interface ListenerEntry {
  readonly type: string
  readonly listener: EventListenerOrEventListenerObject
  readonly capture: boolean
  readonly wrapper: EventListener
  readonly once: boolean
  readonly signal: AbortSignal | undefined
  abortHandler: (() => void) | undefined
}

function normalizeCapture(options?: boolean | AddEventListenerOptions): boolean {
  if (typeof options === 'boolean') {
    return options
  }
  return options?.capture === true
}

function normalizeOnce(options?: boolean | AddEventListenerOptions): boolean {
  return typeof options === 'object' && options !== null && options.once === true
}

function normalizeSignal(options?: boolean | AddEventListenerOptions): AbortSignal | undefined {
  return typeof options === 'object' && options !== null ? options.signal : undefined
}

/**
 * Wraps window event listeners (keyed by type + callback + normalized capture, following DOM
 * semantics for duplicate adds, `once` and `signal`) plus window timers/frames, so tests can
 * assert that a gesture left no resources behind.
 */
export function installDragResourceLedger(): DragResourceLedger {
  const entries: ListenerEntry[] = []
  const originalAdd = window.addEventListener
  const originalRemove = window.removeEventListener

  function findEntry(
    type: string,
    listener: EventListenerOrEventListenerObject,
    capture: boolean,
  ): ListenerEntry | undefined {
    return entries.find(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
    )
  }

  function indexOfEntry(entry: ListenerEntry): number {
    return entries.indexOf(entry)
  }

  function dropEntry(entry: ListenerEntry, callNativeRemove: boolean): void {
    const index = indexOfEntry(entry)
    if (index >= 0) {
      entries.splice(index, 1)
    }
    if (entry.abortHandler !== undefined && entry.signal !== undefined) {
      entry.signal.removeEventListener('abort', entry.abortHandler)
      entry.abortHandler = undefined
    }
    if (callNativeRemove) {
      originalRemove.call(window, entry.type, entry.wrapper, entry.capture)
    }
  }

  function addListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    if (listener === null) {
      return
    }
    const capture = normalizeCapture(options)
    if (findEntry(type, listener, capture) !== undefined) {
      return
    }
    const once = normalizeOnce(options)
    const signal = normalizeSignal(options)
    if (signal?.aborted === true) {
      return
    }
    const holder: { entry?: ListenerEntry } = {}
    const wrapper = function (this: EventTarget, event: Event): void {
      const entry = holder.entry
      if (entry === undefined) {
        return
      }
      if (once) {
        dropEntry(entry, true)
      }
      if (typeof listener === 'function') {
        listener.call(this, event)
      } else {
        listener.handleEvent(event)
      }
    }
    const entry: ListenerEntry = {
      type,
      listener,
      capture,
      wrapper,
      once,
      signal,
      abortHandler: undefined,
    }
    holder.entry = entry
    if (signal !== undefined) {
      const abortHandler = () => {
        dropEntry(entry, false)
      }
      entry.abortHandler = abortHandler
      signal.addEventListener('abort', abortHandler, { once: true })
    }
    entries.push(entry)
    originalAdd.call(window, type, wrapper, options)
  }

  function removeListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ): void {
    if (listener === null) {
      return
    }
    const capture = normalizeCapture(options)
    const entry = findEntry(type, listener, capture)
    if (entry === undefined) {
      originalRemove.call(window, type, listener, options)
      return
    }
    dropEntry(entry, true)
  }

  window.addEventListener = function (
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    addListener(type, listener, options)
  } as typeof window.addEventListener
  window.removeEventListener = function (
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ): void {
    removeListener(type, listener, options)
  } as typeof window.removeEventListener

  const activeTimeouts = new Set<ReturnType<typeof setTimeout>>()
  const activeFrames = new Set<number>()
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  const originalRequestAnimationFrame = globalThis.requestAnimationFrame
  const originalCancelAnimationFrame = globalThis.cancelAnimationFrame

  const patchedSetTimeout = function (
    handler: TimerHandler,
    timeout?: number,
    ...args: unknown[]
  ): ReturnType<typeof setTimeout> {
    const holder: { id?: ReturnType<typeof setTimeout> } = {}
    const invoke = () => {
      if (holder.id !== undefined) {
        activeTimeouts.delete(holder.id)
      }
      if (typeof handler === 'function') {
        ;(handler as (...callArgs: unknown[]) => void)(...args)
      }
    }
    const id = originalSetTimeout(invoke, timeout)
    holder.id = id
    activeTimeouts.add(id)
    return id
  }
  const patchedClearTimeout = function (id?: ReturnType<typeof setTimeout>): void {
    if (id !== undefined) {
      activeTimeouts.delete(id)
    }
    originalClearTimeout(id)
  }
  const patchedRequestAnimationFrame = function (callback: FrameRequestCallback): number {
    let id = 0
    id = originalRequestAnimationFrame((timestamp) => {
      activeFrames.delete(id)
      callback(timestamp)
    })
    activeFrames.add(id)
    return id
  }
  const patchedCancelAnimationFrame = function (id: number): void {
    activeFrames.delete(id)
    originalCancelAnimationFrame(id)
  }

  globalThis.setTimeout = patchedSetTimeout as typeof globalThis.setTimeout
  globalThis.clearTimeout = patchedClearTimeout as typeof globalThis.clearTimeout
  globalThis.requestAnimationFrame =
    patchedRequestAnimationFrame as typeof globalThis.requestAnimationFrame
  globalThis.cancelAnimationFrame =
    patchedCancelAnimationFrame as typeof globalThis.cancelAnimationFrame

  let restored = false
  return {
    get listeners() {
      return entries.map((entry) => ({ type: entry.type, capture: entry.capture }))
    },
    get pendingTimeouts() {
      return activeTimeouts.size
    },
    get pendingFrames() {
      return activeFrames.size
    },
    get pendingProbes() {
      return document.querySelectorAll('[data-drag-probe="true"]').length
    },
    probeCount() {
      return document.querySelectorAll('[data-drag-probe="true"]').length
    },
    listenerCount(type?: string) {
      return type === undefined
        ? entries.length
        : entries.filter((entry) => entry.type === type).length
    },
    restore() {
      if (restored) {
        return
      }
      restored = true
      window.addEventListener = originalAdd
      window.removeEventListener = originalRemove
      globalThis.setTimeout = originalSetTimeout
      globalThis.clearTimeout = originalClearTimeout
      globalThis.requestAnimationFrame = originalRequestAnimationFrame
      globalThis.cancelAnimationFrame = originalCancelAnimationFrame
      while (entries.length > 0) {
        const entry = entries[0]
        if (entry === undefined) {
          break
        }
        dropEntry(entry, true)
      }
      activeTimeouts.clear()
      activeFrames.clear()
    },
  }
}
