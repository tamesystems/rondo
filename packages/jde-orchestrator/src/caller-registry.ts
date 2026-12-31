/** @public */
export type CallerEffect = 'read' | 'mutation' | 'unknown'

/** @public */
export type CallerEndpointRef = { readonly path: string; readonly serviceVersion: string }

/** @public */
export interface CallerSourceProvenance {
  readonly repo: string
  readonly file: string
  readonly line: number
  readonly commit: string
  readonly capturedAt: string
  readonly extractor: string
}

/** @public */
export interface CallerAliasEntry {
  readonly alias: string
  readonly target: string
  readonly aliasKind: 'name' | 'reverse-proxy' | 'versioned-route'
  readonly provenance: CallerSourceProvenance
}

/** @public */
export interface CallerInventoryEntry {
  readonly id: string
  readonly app: string
  readonly action: string
  readonly endpoint: CallerEndpointRef
  readonly effect: CallerEffect
  readonly provenance: CallerSourceProvenance
  readonly contractIds?: readonly string[] | undefined
}

/** @public */
export interface CallerRegistryV1 {
  readonly schemaVersion: 1
  readonly registryId: string
  readonly generatedAt: string
  readonly callers: readonly CallerInventoryEntry[]
  readonly aliases: readonly CallerAliasEntry[]
}

/** @public */
export interface CallerRegistryValidationError {
  readonly path: string
  readonly code: string
  readonly message: string
}

/** @public */
export type ParseCallerRegistryResult =
  | { readonly ok: true; readonly registry: CallerRegistryV1 }
  | { readonly ok: false; readonly errors: readonly CallerRegistryValidationError[] }

/** @public */
export interface OrchestrationCatalogTarget {
  readonly omwObjectName: string
  readonly name: string
  readonly serviceVersions?: readonly string[] | undefined
}

/** @public */
export type CallerMappingResolution = Readonly<{ caller: CallerInventoryEntry; endpoint: string }> &
  (
    | {
        readonly kind: 'exact'
        readonly orchestrationToken: string
        readonly matchedOn: 'name' | 'omwObjectName'
        readonly target: OrchestrationCatalogTarget
      }
    | Readonly<{ kind: 'alias'; alias: CallerAliasEntry; target: OrchestrationCatalogTarget }>
    | {
        readonly kind: 'ambiguous'
        readonly tier: 'exact' | 'alias'
        readonly key: string
        readonly candidates: readonly [
          OrchestrationCatalogTarget,
          OrchestrationCatalogTarget,
          ...OrchestrationCatalogTarget[],
        ]
      }
    | {
        readonly kind: 'unresolved'
        readonly reason:
          | 'not-in-catalog'
          | 'malformed-endpoint'
          | 'unsupported-route'
          | 'service-version-mismatch'
          | 'alias-conflict'
      }
  )

function frozenCopy<T>(value: T): T {
  if (Array.isArray(value)) {
    return Object.freeze(value.map(frozenCopy)) as T
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).map(([key, item]) => [key, frozenCopy(item as unknown)])
    return Object.freeze(Object.fromEntries(entries)) as T
  }
  return value
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

const unsafePath =
  /\.\.|\/\/|\/\.(?:\/|$)|[?#\\\s\p{Cc}\p{Cf}]|%(?![\da-f]{2})|%(?:2e|2f|5c|[01][\da-f]|7f)/iu
function validPath(value: unknown): boolean {
  return text(value) && value.startsWith('/') && !unsafePath.test(value)
}

const iso =
  /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/
function timestamp(value: unknown): boolean {
  // Date.parse alone rolls impossible dates like February 30 into the next month.
  const day = text(value) && iso.test(value) && value.slice(0, 10)
  return !!day && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day)
}

function add<T>(index: Map<string, T[]>, key: string, item: T): void {
  const bucket = index.get(key) ?? []
  bucket.push(item)
  index.set(key, bucket)
}

type Report = (path: string, code: string, message: string) => void
type Edge = { target: string; path: string }

// Consume the private adjacency lists. Vertices are unseen, active or removed (finished).
function checkCycles(graph: Map<string, Edge[]>, report: Report): void {
  const active = new Set<string>()
  for (const root of graph.keys()) {
    const stack = [root]
    for (let key = stack.at(-1); key; key = stack.at(-1)) {
      active.add(key)
      const edge = graph.get(key)?.pop()
      if (!edge) {
        active.delete(key)
        graph.delete(key)
        stack.pop()
      } else if (active.has(edge.target)) {
        report(edge.path, 'invalid-field', 'Alias target creates a cycle.')
      } else if (graph.has(edge.target)) {
        stack.push(edge.target)
      }
    }
  }
}

type Reader = (value: unknown, path: string) => unknown
type Test = (value: unknown) => boolean

// Read only own data properties, including on arrays. Never evaluate a supplied accessor.
function readers(report: Report) {
  function field(test: Test, code = 'invalid-field', expected = 'a nonblank string'): Reader {
    return (value, path) => {
      if (!test(value)) {
        report(path, code, `Expected ${expected}.`)
      }
      return value
    }
  }

  function read(input: object, key: string, path: string, reader: Reader) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key)
    if (descriptor && (!descriptor.enumerable || !('value' in descriptor))) {
      return report(path, 'invalid-field', 'Expected an enumerable data field.')
    }
    return reader(descriptor?.value, path)
  }

  function guard<T>(reader: (value: unknown, path: string) => T) {
    return (value: unknown, path: string) => {
      try {
        return reader(value, path)
      } catch {
        return report(path, 'invalid-field', 'Cannot read registry fields.')
      }
    }
  }
  function record(code: string, fields: Record<string, Reader>) {
    const plain = (v: object) => [null, Object.prototype].includes(Reflect.getPrototypeOf(v))
    return guard((value, path) => {
      if (!value || typeof value !== 'object' || !plain(value)) {
        return report(path, code, 'Expected a plain object.')
      }
      const prefix = path === '$' ? '' : path + '.'
      for (const key of Reflect.ownKeys(value)) {
        if (!Object.hasOwn(fields, key)) {
          report(prefix + String(key), 'unknown-field', 'Unrecognized field.')
        }
      }
      const out: Record<string, unknown> = {}
      for (const [key, reader] of Object.entries(fields)) {
        const item = read(value, key, prefix + key, reader)
        if (item !== undefined) {
          out[key] = item
        }
      }
      return out
    })
  }

  function list(item: Reader): Reader {
    return guard((value, path) => {
      if (!Array.isArray(value)) {
        return report(path, 'invalid-field', 'Expected an array.')
      }
      const items: unknown[] = []
      for (const key of Reflect.ownKeys(value).filter((k) => k !== 'length')) {
        if (typeof key !== 'string' || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) {
          report(path + '.' + String(key), 'unknown-field', 'Unrecognized array field.')
        } else {
          items[Number(key)] = read(value, key, `${path}[${key}]`, item)
        }
      }
      if (Object.keys(items).length !== value.length) {
        report(path, 'invalid-field', 'Array entries cannot be omitted.')
      }
      return items
    })
  }
  return { field, record, list }
}

/** Validate a versioned inventory and retain source evidence for every caller and alias. @public */
export function parseCallerRegistry(raw: unknown): ParseCallerRegistryResult {
  const errors: CallerRegistryValidationError[] = []
  const report: Report = (path, code, message) => void errors.push({ path, code, message })
  const { field, record, list } = readers(report)
  const graph = new Map<string, Edge[]>()
  function unique(): Reader {
    const seen = new Set<unknown>()
    return (value, path) => {
      if (text(value) && seen.has(value)) {
        report(path, 'duplicate-id', 'This identifier must be unique.')
      }
      seen.add(value)
      return string(value, path)
    }
  }

  const string = field(text)
  const action = unique()
  const source = field(text, 'invalid-provenance')
  const line: Test = (v) => Number.isSafeInteger(v) && Number(v) > 0
  const hex: Test = (v) => text(v) && /^[a-f\d]{7,40}$/i.test(v)
  const provenance = record('invalid-provenance', {
    repo: source,
    file: source,
    extractor: source,
    line: field(line, 'invalid-provenance', 'a positive line number'),
    commit: field(hex, 'invalid-provenance', 'a hexadecimal commit of 7 to 40 digits'),
    capturedAt: field(timestamp, 'invalid-provenance', 'a timestamp with a time zone'),
  })
  const effect: Test = (v) => v === 'read' || v === 'mutation' || v === 'unknown'
  const caller = record('invalid-field', {
    id: unique(),
    app: string,
    action: string,
    provenance,
    effect: field(effect, 'invalid-effect', 'read, mutation or unknown'),
    endpoint: record('invalid-endpoint', {
      path: field(validPath, 'invalid-endpoint', 'a valid absolute path'),
      serviceVersion: field(text, 'invalid-endpoint'),
    }),
    contractIds: (v, at) => (v === undefined ? undefined : list(unique())(v, at)),
  })
  const validAlias: Test = (v) => text(v) && (!v.startsWith('/') || validPath(v))
  const kind: Test = (v) => v === 'name' || v === 'reverse-proxy' || v === 'versioned-route'
  const alias = record('invalid-field', {
    alias: field(validAlias, 'invalid-endpoint', 'a name or valid absolute path'),
    target: string,
    provenance,
    aliasKind: field(kind, 'invalid-field', 'a supported alias kind'),
  })
  const root = record('invalid-field', {
    schemaVersion: field((v) => v === 1, 'unsupported-schema-version', 'schema version 1'),
    registryId: string,
    generatedAt: field(timestamp, 'invalid-field', 'a timestamp with a time zone'),
    callers: list((value, path) => {
      const row = caller(value, path)
      if (row && text(row.app) && text(row.action)) {
        action(JSON.stringify([row.app, row.action]), path + '.action')
      }
      return row
    }),
    aliases: list((value, path) => {
      const row = alias(value, path)
      if (row && text(row.alias) && text(row.target)) {
        add(graph, row.alias, { target: row.target, path: path + '.target' })
      }
      return row
    }),
  })
  const registry: unknown = root(raw, '$')
  checkCycles(graph, report)
  return frozenCopy(
    errors.length ? { ok: false, errors } : { ok: true, registry: registry as CallerRegistryV1 },
  )
}

type Reason = Extract<CallerMappingResolution, { kind: 'unresolved' }>['reason']
const route = /^\/jderest\/(?:(v[23])\/)?orchestrator\/([^/]+)$/

function parseRoute(endpoint: string) {
  const malformed = { malformed: true }
  if (!validPath(endpoint)) {
    return malformed
  }
  const [, version, raw] = route.exec(endpoint) ?? []
  try {
    const token = raw ? decodeURIComponent(raw) : ''
    return raw && !text(token) ? malformed : { token, version }
  } catch {
    return malformed
  }
}

function mismatch(route: string | undefined, service: string, target: OrchestrationCatalogTarget) {
  return (route && route !== service) || target.serviceVersions?.includes(service) === false
}

/** Resolve exact names first, retaining competing and missing alias evidence. @public */
export function resolveCallerMappings(
  registry: CallerRegistryV1,
  catalog: readonly OrchestrationCatalogTarget[],
): readonly CallerMappingResolution[] {
  const targets = new Map<string, OrchestrationCatalogTarget[]>()
  const aliases = new Map<string, CallerAliasEntry[]>()
  for (const target of catalog) {
    add(targets, target.name, target)
    add(targets, target.omwObjectName, target)
  }
  for (const entry of registry.aliases) {
    add(aliases, entry.alias, entry)
  }

  function lookup(endpoint: string, token: string) {
    const exact = token ? targets.get(token) : undefined
    const keys = token ? [endpoint, token] : [endpoint]
    const matches = exact ? [] : keys.flatMap((key) => aliases.get(key) ?? [])
    const hits = exact ?? matches.flatMap((entry) => targets.get(entry.target) ?? [])
    const missing = matches.some((entry) => !targets.has(entry.target))
    const alias = matches[0]
    return { alias, key: alias?.alias ?? token, missing, hits: new Set(hits) }
  }

  function resolve(caller: CallerInventoryEntry): CallerMappingResolution {
    const { path: endpoint, serviceVersion } = caller.endpoint
    const base = { caller, endpoint }
    const unresolved = (reason: Reason) => ({ ...base, kind: 'unresolved', reason }) as const
    const parsed = parseRoute(endpoint)
    if ('malformed' in parsed) {
      return unresolved('malformed-endpoint')
    }
    const { token, version } = parsed
    const { alias, key, missing, hits } = lookup(endpoint, token)
    const [target, second, ...rest] = hits
    if (!target) {
      return unresolved(token || alias ? 'not-in-catalog' : 'unsupported-route')
    }
    if (second) {
      return {
        ...base,
        kind: 'ambiguous',
        tier: alias ? 'alias' : 'exact',
        key,
        candidates: [target, second, ...rest],
      }
    }
    if (missing) {
      return unresolved('alias-conflict')
    }
    if (mismatch(version, serviceVersion, target)) {
      return unresolved('service-version-mismatch')
    }
    if (alias) {
      return { ...base, kind: 'alias', alias, target }
    }
    const matchedOn = target.name === token ? 'name' : 'omwObjectName'
    return { ...base, kind: 'exact', orchestrationToken: token, matchedOn, target }
  }
  return frozenCopy(registry.callers.map(resolve))
}
