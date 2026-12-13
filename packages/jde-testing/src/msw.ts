import { buildSyntheticExpiredReply, SYNTHETIC_JDE_FIXTURES } from './fixtures.ts'

/**
 * Recursive JSON value type structurally compatible with MSW `HttpResponse.json`.
 *
 * @public
 */
export type MswJsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly MswJsonValue[]
  | { readonly [key: string]: MswJsonValue }

/**
 * Minimal structural subset of a Fetch `Request` passed into MSW resolvers, kept DOM-free.
 *
 * @public
 */
export interface MswRequestLike {
  readonly url: string
  readonly method: string
  readonly headers: { get(name: string): string | null }
  json(): Promise<unknown>
  text(): Promise<string>
}

/**
 * Minimal structural subset of MSW v2 resolver info (`{ request, params }`).
 *
 * @public
 */
export interface MswResolverInfo {
  readonly request: MswRequestLike
  readonly params: Readonly<Record<string, string | readonly string[] | undefined>>
}

/**
 * Minimal structural subset of MSW `HttpResponse.json` response init options.
 *
 * @public
 */
export interface MswHttpResponseInit {
  readonly status?: number | undefined
  readonly statusText?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
}

/**
 * Structural interface matching MSW v2 `HttpResponse`.
 *
 * @public
 */
export interface MswHttpResponseLike<TResponse = unknown> {
  json(body: MswJsonValue, init?: MswHttpResponseInit): TResponse
}

/**
 * Structural signature matching an MSW v2 `http.post` / `http.get` handler registrar.
 *
 * @public
 */
export type MswRouteRegistrar<THandler = unknown, TResponse = unknown> = (
  path: string,
  resolver: (info: MswResolverInfo) => TResponse | Promise<TResponse>,
) => THandler

/**
 * Structural interface matching MSW v2 `http`.
 *
 * @public
 */
export interface MswHttpLike<THandler = unknown, TResponse = unknown> {
  readonly post: MswRouteRegistrar<THandler, TResponse>
  readonly get?: MswRouteRegistrar<THandler, TResponse> | undefined
}

/**
 * Declarative HTTP JSON reply returned from custom `MswHandlerOptions` callbacks.
 *
 * @public
 */
export interface MswEndpointReply {
  readonly status?: number | undefined
  readonly statusText?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly body: unknown
}

/**
 * Context supplied to `MswHandlerOptions.onTokenRequest`.
 *
 * @public
 */
export interface MswTokenLoginContext {
  readonly payload: unknown
  readonly request: MswRequestLike
}

/**
 * Context supplied to `MswHandlerOptions.onTokenValidate`.
 *
 * @public
 */
export interface MswTokenValidateContext {
  readonly payload: unknown
  readonly request: MswRequestLike
}

/**
 * Context supplied to `MswHandlerOptions.onTokenLogout`.
 *
 * @public
 */
export interface MswTokenLogoutContext {
  readonly payload: unknown
  readonly request: MswRequestLike
}

/**
 * Context supplied to `MswHandlerOptions.onOrchestration` for both `/jderest/orchestrator/:name`
 * and `/jderest/v3/orchestrator/:name`.
 *
 * @public
 */
export interface MswOrchestrationContext {
  readonly name: string
  readonly version: 'v2' | 'v3'
  readonly payload: unknown
  readonly request: MswRequestLike
}

/**
 * Context supplied to `MswHandlerOptions.onDataService` for `/jderest/v2/dataservice`.
 *
 * @public
 */
export interface MswDataServiceContext {
  readonly payload: unknown
  readonly request: MswRequestLike
}

/**
 * Configuration for `createAisMswHandlers`.
 *
 * @public
 */
export interface MswHandlerOptions {
  /** Base AIS server URL (for example `https://ais.example.com` or `https://ais.example.com/jderest`). Defaults to `'*'` matching any origin. */
  readonly baseUrl?: string | undefined
  /** Default synthetic token issued by `/jderest/v2/tokenrequest` and accepted by `/validate`. */
  readonly defaultToken?: string | undefined
  readonly defaultEnvironment?: string | undefined
  readonly defaultRole?: string | undefined
  readonly onTokenRequest?:
    | ((context: MswTokenLoginContext) => MswEndpointReply | Promise<MswEndpointReply>)
    | undefined
  readonly onTokenValidate?:
    | ((context: MswTokenValidateContext) => MswEndpointReply | Promise<MswEndpointReply>)
    | undefined
  readonly onTokenLogout?:
    | ((context: MswTokenLogoutContext) => MswEndpointReply | Promise<MswEndpointReply>)
    | undefined
  readonly onOrchestration?:
    | ((context: MswOrchestrationContext) => MswEndpointReply | Promise<MswEndpointReply>)
    | undefined
  readonly onDataService?:
    | ((context: MswDataServiceContext) => MswEndpointReply | Promise<MswEndpointReply>)
    | undefined
}

function normalizeBasePrefix(baseUrl: string | undefined): string {
  if (baseUrl === undefined || baseUrl.trim() === '') {
    return '*'
  }
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  return trimmed.endsWith('/jderest') ? trimmed.slice(0, -'/jderest'.length) : trimmed
}

async function readJsonPayload(request: MswRequestLike): Promise<unknown> {
  try {
    return await request.json()
  } catch {
    return undefined
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readStringField(record: unknown, key: string): string | undefined {
  if (!isPlainRecord(record)) {
    return undefined
  }
  const value = record[key]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function toJsonValue(value: unknown): MswJsonValue {
  if (value === undefined) {
    return null
  }
  return JSON.parse(JSON.stringify(value)) as MswJsonValue
}

function sendReply<TResponse>(
  HttpResponse: MswHttpResponseLike<TResponse>,
  reply: MswEndpointReply,
): TResponse {
  const init: MswHttpResponseInit = {
    status: reply.status ?? 200,
    ...(reply.statusText !== undefined ? { statusText: reply.statusText } : {}),
    ...(reply.headers !== undefined ? { headers: reply.headers } : {}),
  }
  return HttpResponse.json(toJsonValue(reply.body), init)
}

function defaultTokenReply(
  payload: unknown,
  defaultToken: string,
  defaultEnvironment: string,
  defaultRole: string,
): MswEndpointReply {
  const username = readStringField(payload, 'username') ?? 'DEMO_USER'
  const environment = readStringField(payload, 'environment') ?? defaultEnvironment
  const role = readStringField(payload, 'role') ?? defaultRole
  return {
    status: 200,
    body: {
      username,
      environment,
      role,
      userInfo: {
        token: defaultToken,
        username,
        alphaName: 'Synthetic Operator',
        addressNumber: 1001,
        environment,
        role,
      },
    },
  }
}

function defaultValidateReply(payload: unknown, defaultToken: string): MswEndpointReply {
  const token = readStringField(payload, 'token')
  if (token !== undefined && token === defaultToken) {
    return { status: 200, body: { isValidSession: true } }
  }
  return { status: 444, body: buildSyntheticExpiredReply() }
}

function defaultDataServiceReply(): MswEndpointReply {
  return {
    status: 200,
    body: {
      fs_DATABROWSE_F41021: {
        data: {
          gridData: {
            rowset: [],
            summary: { records: 0, moreRecords: false },
          },
        },
      },
    },
  }
}

function resolveParamName(
  params: Readonly<Record<string, string | readonly string[] | undefined>>,
): string {
  const raw = params['name']
  if (typeof raw === 'string') {
    return raw
  }
  if (Array.isArray(raw) && typeof raw[0] === 'string') {
    return raw[0]
  }
  return ''
}

/**
 * Builds MSW v2 request handlers for JD Edwards AIS endpoints (`/jderest/v2/tokenrequest`,
 * `/validate`, `/logout`, `/jderest/orchestrator/:name`, `/jderest/v3/orchestrator/:name`, and
 * `/jderest/v2/dataservice`) using structural MSW interfaces so callers without `msw` installed
 * incur zero runtime or type-check dependencies.
 *
 * @public
 */
export function createAisMswHandlers<THandler = unknown, TResponse = unknown>(
  http: MswHttpLike<THandler, TResponse>,
  HttpResponse: MswHttpResponseLike<TResponse>,
  options: MswHandlerOptions = {},
): readonly THandler[] {
  const prefix = normalizeBasePrefix(options.baseUrl)
  const defaultToken = options.defaultToken ?? 'synthetic-ais-token'
  const defaultEnvironment = options.defaultEnvironment ?? 'JDV920'
  const defaultRole = options.defaultRole ?? '*ALL'

  const handleOrchestration =
    (version: 'v2' | 'v3') =>
    async (info: MswResolverInfo): Promise<TResponse> => {
      const payload = await readJsonPayload(info.request)
      const name = resolveParamName(info.params)
      const reply =
        options.onOrchestration !== undefined
          ? await options.onOrchestration({ name, version, payload, request: info.request })
          : { status: 200, body: SYNTHETIC_JDE_FIXTURES.cleanSuccess.response }
      return sendReply(HttpResponse, reply)
    }

  return [
    http.post(`${prefix}/jderest/v2/tokenrequest`, async (info) => {
      const payload = await readJsonPayload(info.request)
      const reply =
        options.onTokenRequest !== undefined
          ? await options.onTokenRequest({ payload, request: info.request })
          : defaultTokenReply(payload, defaultToken, defaultEnvironment, defaultRole)
      return sendReply(HttpResponse, reply)
    }),
    http.post(`${prefix}/jderest/v2/tokenrequest/validate`, async (info) => {
      const payload = await readJsonPayload(info.request)
      const reply =
        options.onTokenValidate !== undefined
          ? await options.onTokenValidate({ payload, request: info.request })
          : defaultValidateReply(payload, defaultToken)
      return sendReply(HttpResponse, reply)
    }),
    http.post(`${prefix}/jderest/v2/tokenrequest/logout`, async (info) => {
      const payload = await readJsonPayload(info.request)
      const reply =
        options.onTokenLogout !== undefined
          ? await options.onTokenLogout({ payload, request: info.request })
          : { status: 200, body: { deprecated: false } }
      return sendReply(HttpResponse, reply)
    }),
    http.post(`${prefix}/jderest/orchestrator/:name`, handleOrchestration('v2')),
    http.post(`${prefix}/jderest/v3/orchestrator/:name`, handleOrchestration('v3')),
    http.post(`${prefix}/jderest/v2/dataservice`, async (info) => {
      const payload = await readJsonPayload(info.request)
      const reply =
        options.onDataService !== undefined
          ? await options.onDataService({ payload, request: info.request })
          : defaultDataServiceReply()
      return sendReply(HttpResponse, reply)
    }),
  ]
}
