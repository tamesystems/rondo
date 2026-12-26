/**
 * Canonical HTTP method accepted by a Studio or AIS route.
 *
 * @public
 */
export type StudioRouteMethod = 'GET' | 'POST'

/**
 * Security classification for a Studio or AIS route.
 *
 * @public
 */
export type StudioRouteKind = 'read' | 'write' | 'execute'

/**
 * Response payload framing expected for a Studio or AIS route.
 *
 * @public
 */
export type StudioRouteBody = 'json' | 'binary'

/**
 * Canonical typed route descriptor shared by Studio read/write clients and Studio Gateway.
 *
 * @public
 */
export interface StudioRouteDescriptor {
  /** Exact route path or trailing-slash prefix (e.g. `/jderest/studio/udo/getSingle/`). */
  readonly path: string
  /** Allowed HTTP methods for this route. */
  readonly method: readonly StudioRouteMethod[]
  /** Route safety classification (`read`, `write`, or `execute`). */
  readonly kind: StudioRouteKind
  /** Expected response payload encoding (`json` or `binary`). */
  readonly body: StudioRouteBody
  /** True only when repeating the request is side-effect-free. */
  readonly idempotent: boolean
  /** True for routes served only through the Studio Gateway (login, defaultconfig). */
  readonly gatewayOnly?: true | undefined
  /** True when a read route is also permitted through `StudioWriteClient` (e.g. `getnotes`). */
  readonly writeClientAllowed?: true | undefined
}

const GET_OR_POST: readonly StudioRouteMethod[] = Object.freeze(['GET', 'POST'])
const GET_ONLY: readonly StudioRouteMethod[] = Object.freeze(['GET'])
const POST_ONLY: readonly StudioRouteMethod[] = Object.freeze(['POST'])

function defineRoute(
  path: string,
  method: readonly StudioRouteMethod[],
  kind: StudioRouteKind,
  options: {
    readonly body?: StudioRouteBody | undefined
    readonly idempotent?: boolean | undefined
    readonly gatewayOnly?: true | undefined
    readonly writeClientAllowed?: true | undefined
  } = {},
): StudioRouteDescriptor {
  return Object.freeze({
    path,
    method,
    kind,
    body: options.body ?? 'json',
    idempotent: options.idempotent ?? kind === 'read',
    ...(options.gatewayOnly ? { gatewayOnly: true } : {}),
    ...(options.writeClientAllowed ? { writeClientAllowed: true } : {}),
  })
}

/**
 * Single canonical typed route table for EnterpriseOne Orchestrator Studio and public AIS routes.
 * Both Studio read/write clients and the Studio Gateway derive their allowlists from this table.
 *
 * @public
 */
export const STUDIO_CANONICAL_ROUTES: readonly StudioRouteDescriptor[] = Object.freeze([
  // Gateway-only discovery and authentication routes (read-class; permitted in read-only environments)
  defineRoute('/jderest/v2/defaultconfig', GET_OR_POST, 'read', { gatewayOnly: true }),
  defineRoute('/jderest/studio/login', POST_ONLY, 'read', {
    idempotent: false,
    gatewayOnly: true,
  }),
  // Read-only Studio and public AIS discovery/OpenAPI routes (Gate 2)
  defineRoute('/jderest/studio/getStudioVersion', GET_OR_POST, 'read'),
  defineRoute('/jderest/studio/getAllSecurity', GET_OR_POST, 'read'),
  defineRoute('/jderest/studio/getProductCodes', GET_OR_POST, 'read'),
  defineRoute('/jderest/studio/getE1LaunchUrl', GET_OR_POST, 'read'),
  defineRoute('/jderest/studio/udo/getActionSecurity/', GET_OR_POST, 'read'),
  defineRoute('/jderest/studio/udo/getcategories/', GET_OR_POST, 'read'),
  defineRoute('/jderest/studio/udo/getList/', GET_OR_POST, 'read'),
  defineRoute('/jderest/studio/udo/getTreeList/', GET_OR_POST, 'read'),
  defineRoute('/jderest/studio/udo/getTreeListForSubType/', GET_OR_POST, 'read'),
  defineRoute('/jderest/studio/udo/getSingle/', GET_OR_POST, 'read'),
  defineRoute('/jderest/studio/udo/readSingle/', GET_OR_POST, 'read'),
  defineRoute('/jderest/studio/udo/dependencies/', GET_OR_POST, 'read'),
  defineRoute('/jderest/studio/udo/getnotes/', GET_OR_POST, 'read', { writeClientAllowed: true }),
  defineRoute('/jderest/studio/orchestrator/getInputs', POST_ONLY, 'read'),
  defineRoute('/jderest/studio/orchestrator/getStepInputs', POST_ONLY, 'read'),
  defineRoute('/jderest/studio/orchestrator/getAvailableOutputs', POST_ONLY, 'read'),
  defineRoute('/jderest/studio/datarequest/getTableOrView/', POST_ONLY, 'read'),
  defineRoute('/jderest/studio/formrequest/getFormList/', POST_ONLY, 'read'),
  defineRoute('/jderest/studio/formrequest/getVersionList/', POST_ONLY, 'read'),
  defineRoute('/jderest/studio/formrequest/getFormSpecs/', POST_ONLY, 'read'),
  defineRoute('/jderest/studio/connector/getSoftCodingList', GET_OR_POST, 'read'),
  defineRoute('/jderest/studio/scheduler/getSchedulerData', POST_ONLY, 'read'),
  defineRoute('/jderest/v2/scheduler/discover', GET_OR_POST, 'read'),
  defineRoute('/jderest/v2/scheduler/list', GET_OR_POST, 'read'),
  defineRoute('/jderest/v2/scheduler/listJobs', GET_OR_POST, 'read'),
  defineRoute('/jderest/v2/scheduler/listExecuting', GET_OR_POST, 'read'),
  defineRoute('/jderest/v2/scheduler/view', GET_OR_POST, 'read'),
  defineRoute('/jderest/discover', GET_OR_POST, 'read'),
  defineRoute('/jderest/v3/open-api-catalog3', GET_ONLY, 'read'),
  defineRoute('/jderest/studio/importexport/export/', POST_ONLY, 'read', {
    body: 'binary',
    idempotent: true,
    writeClientAllowed: true,
  }),
  // Guarded Studio write routes (Gate 3)
  defineRoute('/jderest/studio/udo/reserve/', POST_ONLY, 'write'),
  defineRoute('/jderest/studio/udo/unreserve/', POST_ONLY, 'write'),
  defineRoute('/jderest/studio/udo/save/', POST_ONLY, 'write'),
  defineRoute('/jderest/studio/udo/saveas/', POST_ONLY, 'write'),
  defineRoute('/jderest/studio/udo/requestpublish/', POST_ONLY, 'write'),
  defineRoute('/jderest/studio/udo/updatenote/', POST_ONLY, 'write'),
  defineRoute('/jderest/studio/udo/deletenote/', POST_ONLY, 'write'),
  defineRoute('/jderest/studio/clearAllUserCaches', POST_ONLY, 'write'),
  defineRoute('/jderest/studio/importexport/uploadFile/', POST_ONLY, 'write'),
  defineRoute('/jderest/studio/importexport/saveUploadedFile/', POST_ONLY, 'write'),
  defineRoute('/jderest/studio/workflow/create', POST_ONLY, 'write'),
  defineRoute('/jderest/studio/workflow/activate', POST_ONLY, 'write'),
  defineRoute('/jderest/studio/workflow/deactivate', POST_ONLY, 'write'),
  // Live orchestration execution / debugger routes
  defineRoute('/jderest/studio/client/orchestrator/', POST_ONLY, 'execute'),
])

const NON_CANONICAL_PATH_RE = /[%\\;?#\s\p{Cc}]|\/\/|\.\.|(?:^|\/)\.(?:\/|$)/u

function isCanonicalStudioPathname(pathname: string): boolean {
  return pathname.startsWith('/') && !NON_CANONICAL_PATH_RE.test(pathname)
}

function matchesRoutePath(pathname: string, routePath: string): boolean {
  return routePath.endsWith('/') ? pathname.startsWith(routePath) : pathname === routePath
}

/**
 * Classifies a canonical `(pathname, method)` pair against `STUDIO_CANONICAL_ROUTES`.
 * Returns `undefined` (deny-by-default) for non-canonical paths (`%`, `;`, `//`, `..`, `\`,
 * single-dot segments, query/fragment, whitespace, control characters), disallowed HTTP methods,
 * or unlisted routes (including `/jderest/studio/studioFormService`).
 *
 * @public
 */
export function classifyStudioRoute(
  pathname: string,
  method: string,
): StudioRouteDescriptor | undefined {
  if (!isCanonicalStudioPathname(pathname)) {
    return undefined
  }
  const normalizedMethod = method.toUpperCase()
  if (normalizedMethod !== 'GET' && normalizedMethod !== 'POST') {
    return undefined
  }
  return STUDIO_CANONICAL_ROUTES.find(
    (entry) => matchesRoutePath(pathname, entry.path) && entry.method.includes(normalizedMethod),
  )
}
