/**
 * Minimal structural subset of Fetch `Headers` kept DOM-free for ES2022-only consumers.
 * Standard browser, Node 24, and React Native `Headers` instances satisfy this interface.
 *
 * @public
 */
export interface HeadersLike {
  get(name: string): string | null
}

/**
 * Minimal structural subset of `AbortSignal` kept DOM-free for ES2022-only consumers.
 * Standard browser, Node 24, and React Native `AbortSignal` instances satisfy this interface.
 *
 * @public
 */
export interface AbortSignalLike {
  readonly aborted: boolean
  readonly reason?: unknown
  addEventListener?(
    type: 'abort',
    listener: () => void,
    options?: { readonly once?: boolean },
  ): void
  removeEventListener?(type: 'abort', listener: () => void): void
}

/**
 * Minimal structural subset of `AbortController` kept DOM-free for ES2022-only consumers.
 *
 * @public
 */
export interface AbortControllerLike {
  readonly signal: AbortSignalLike
  abort(reason?: unknown): void
}

/**
 * Minimal structural subset of a byte-oriented `ReadableStreamDefaultReader`.
 *
 * @public
 */
export interface ReadableStreamReaderLike {
  read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array | undefined }>
  cancel?(reason?: unknown): Promise<void>
  releaseLock?(): void
}

/**
 * Minimal structural subset of a byte-oriented `ReadableStream`.
 *
 * @public
 */
export interface ReadableStreamLike {
  getReader(): ReadableStreamReaderLike
  cancel?(reason?: unknown): Promise<void>
}

/**
 * Minimal structural subset of Fetch `Response` kept DOM-free for ES2022-only consumers.
 * Standard browser, Node 24, and React Native `Response` instances satisfy this interface.
 *
 * @public
 */
export interface FetchResponseLike {
  readonly ok: boolean
  readonly status: number
  readonly statusText?: string | undefined
  readonly headers: HeadersLike
  readonly body?: ReadableStreamLike | null | undefined
  text(): Promise<string>
  arrayBuffer?(): Promise<ArrayBuffer>
}

/**
 * Structural headers map accepted in `FetchInitLike`.
 *
 * @public
 */
export type FetchHeadersInitLike =
  | Readonly<Record<string, string>>
  | HeadersLike
  | readonly (readonly string[])[]

/**
 * Fetch cache mode literals without relying on DOM `RequestCache`.
 *
 * @public
 */
export type FetchCacheLike =
  | 'default'
  | 'no-store'
  | 'reload'
  | 'no-cache'
  | 'force-cache'
  | 'only-if-cached'

/**
 * Fetch credentials mode literals without relying on DOM `RequestCredentials`.
 *
 * @public
 */
export type FetchCredentialsLike = 'omit' | 'same-origin' | 'include'

/**
 * Minimal structural subset of Fetch `RequestInit` kept DOM-free for ES2022-only consumers.
 *
 * @public
 */
export interface FetchInitLike {
  readonly method?: string | undefined
  readonly headers?: FetchHeadersInitLike | undefined
  readonly body?: unknown
  readonly cache?: FetchCacheLike | undefined
  readonly credentials?: FetchCredentialsLike | undefined
  readonly signal?: AbortSignalLike | null | undefined
}

/**
 * Bivariant Fetch function signature so standard browser, Node 24, and React Native `fetch`
 * implementations as well as custom test doubles are directly assignable without DOM globals.
 *
 * @public
 */
export type FetchLike = {
  bivariance(input: string, init?: FetchInitLike): Promise<FetchResponseLike>
}['bivariance']

/**
 * Minimal structural file representation compatible with browser `File` and binary buffers
 * without requiring DOM `File` or `Blob` globals.
 *
 * @public
 */
export interface BinaryFileLike {
  readonly name: string
  readonly type?: string | undefined
  readonly size?: number | undefined
  readonly bytes?: Uint8Array | (() => Promise<Uint8Array>) | undefined
  arrayBuffer?(): Promise<ArrayBuffer>
}
