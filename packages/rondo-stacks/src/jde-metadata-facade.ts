import {
  AisSessionExpiredError,
  DATA_SERVICE,
  extractAisErrorMessage,
  fetchJargonLabels,
  isInvalidAisTokenReply,
  SERVICE_VERSION_2,
  type EnterpriseOne,
  type OrchestrationClient,
  type UdcOption,
} from '@tamesystems/rondo-host'

import {
  JDE_COMMON_OBJECTS,
  JDE_DATA_DICTIONARY,
  searchJdeObjects,
  type JdeDataDictionaryEntry,
  type JdeObjectCatalogEntry,
} from './jde-metadata.ts'
import type { FormFieldSpec } from './spec.ts'

// On-demand Studio JD Edwards metadata façade for live F0005 UDC values, F9210/F9200 Data
// Dictionary alias reads (with Jargon enrichment and built-in catalog fallback), and F9860
// Object Librarian table/view/form search. Scoped strictly by (tenant, env, user, role, locale)
// so metadata never bleeds across users, roles, environments, or languages.

export interface JdeMetadataScope {
  readonly tenant?: string | undefined
  readonly environment?: string | undefined
  readonly userId?: string | undefined
  readonly role?: string | undefined
  readonly locale?: string | undefined
}

export interface ResolvedJdeMetadataScope {
  readonly tenant: string
  readonly environment: string
  readonly userId: string
  readonly role: string
  readonly locale: string
}

export type MetadataLookupStatus = 'ok' | 'empty' | 'denied' | 'offline'

export type MetadataDeniedCode = 'SECURITY_DENIED' | 'SESSION_EXPIRED'

export type MetadataLookupResult<TOk, TEmpty = TOk> =
  | {
      readonly status: 'ok'
      readonly source: 'live'
      readonly data: TOk
      readonly cached: boolean
      readonly fetchedAtMs: number
      readonly scopeKey: string
    }
  | {
      readonly status: 'empty'
      readonly source: 'live'
      readonly data: TEmpty
      readonly message: string
      readonly cached: boolean
      readonly fetchedAtMs: number
      readonly scopeKey: string
    }
  | {
      readonly status: 'denied'
      readonly code: MetadataDeniedCode
      readonly message: string
      readonly fallback?: TOk | undefined
      readonly cached: boolean
      readonly fetchedAtMs: number
      readonly scopeKey: string
    }
  | {
      readonly status: 'offline'
      readonly message: string
      readonly fallback?: TOk | undefined
      readonly cached: false
      readonly fetchedAtMs: number
      readonly scopeKey: string
    }

export interface MetadataLookupOptions {
  readonly forceRefresh?: boolean | undefined
  readonly maxPageSize?: number | undefined
}

export interface CatalogSearchOptions extends MetadataLookupOptions {
  readonly objectKind?: 'all' | 'table' | 'view' | 'form' | undefined
}

export interface MetadataCacheStoreOptions {
  readonly okTtlMs?: number | undefined
  readonly deniedTtlMs?: number | undefined
  readonly maxEntries?: number | undefined
  readonly now?: (() => number) | undefined
}

interface CacheEntry {
  readonly scopeKey: string
  readonly expiresAtMs: number
  readonly value: MetadataLookupResult<unknown, unknown>
}

export interface MetadataCacheStore {
  get<TOk, TEmpty = TOk>(key: string): MetadataLookupResult<TOk, TEmpty> | undefined
  set<TOk, TEmpty = TOk>(key: string, result: MetadataLookupResult<TOk, TEmpty>): void
  invalidate(scopeKey?: string): void
  clear(): void
  size(): number
  readonly inFlight: Map<string, Promise<MetadataLookupResult<unknown, unknown>>>
  readonly now: () => number
}

export interface StudioJdeMetadataFacadeOptions {
  readonly enterpriseOne?: EnterpriseOne | undefined
  readonly scope?: JdeMetadataScope | undefined
  readonly offline?: boolean | undefined
  readonly cache?: MetadataCacheStore | undefined
  readonly okTtlMs?: number | undefined
  readonly deniedTtlMs?: number | undefined
  readonly maxEntries?: number | undefined
  readonly now?: (() => number) | undefined
}

export interface StudioJdeMetadataFacade {
  readonly scope: ResolvedJdeMetadataScope
  readonly scopeKey: string
  lookupUdcValues(
    productCode: string,
    userDefinedCodes: string,
    options?: MetadataLookupOptions,
  ): Promise<MetadataLookupResult<readonly UdcOption[]>>
  lookupDataDictionaryAlias(
    alias: string,
    options?: MetadataLookupOptions,
  ): Promise<MetadataLookupResult<JdeDataDictionaryEntry, undefined>>
  searchCatalogObjects(
    query: string,
    options?: CatalogSearchOptions,
  ): Promise<MetadataLookupResult<readonly JdeObjectCatalogEntry[]>>
  invalidate(scopeKey?: string): void
  clear(): void
  getCacheSize(): number
}

const DEFAULT_OK_TTL_MS = 5 * 60 * 1000
const DEFAULT_DENIED_TTL_MS = 60 * 1000
const DEFAULT_MAX_CACHE_ENTRIES = 256

const SECURITY_DENIED_PATTERN =
  /not\s+authoriz|unauthoriz|forbidden|view\s+security|row\s+security|action\s+security|data\s+browser\s+security|security\s+error|permission\s+denied|access\s+denied|jas_msg314|\b403\b|\b401\b/i

const SESSION_EXPIRED_PATTERN = /\b444\b|session\s+expired|invalid\s+token|token\s+expired/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readTrimmed(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim()
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return ''
}

function normalizeScopePart(
  override: string | undefined,
  fallback: string | undefined,
  defaultValue: string,
  casing: 'lower' | 'upper' | 'keep',
): string {
  const trimmed = (override ?? fallback ?? '').trim()
  if (trimmed === '') {
    return defaultValue
  }
  if (casing === 'lower') {
    return trimmed.toLowerCase()
  }
  return casing === 'upper' ? trimmed.toUpperCase() : trimmed
}

/** Normalizes tenant, environment, user, role, and locale into a deterministic scope object. */
export function resolveMetadataScope(
  enterpriseOne?: EnterpriseOne,
  overrides?: JdeMetadataScope,
): ResolvedJdeMetadataScope {
  const user = enterpriseOne?.user
  return {
    tenant: normalizeScopePart(overrides?.tenant, undefined, 'default', 'lower'),
    environment: normalizeScopePart(overrides?.environment, user?.environment, 'UNKNOWN', 'upper'),
    userId: normalizeScopePart(overrides?.userId, user?.userId, 'ANONYMOUS', 'upper'),
    role: normalizeScopePart(overrides?.role, user?.role, '*ALL', 'upper'),
    locale: normalizeScopePart(overrides?.locale, user?.locale, 'en_US', 'keep'),
  }
}

/** Builds a cache scope prefix isolating metadata by tenant, env, user, role, and locale. */
export function buildMetadataScopeKey(scope: ResolvedJdeMetadataScope): string {
  return `${scope.tenant}|${scope.environment}|${scope.userId}|${scope.role}|${scope.locale}`
}

function asCachedResult<TOk, TEmpty>(
  result: MetadataLookupResult<TOk, TEmpty>,
): MetadataLookupResult<TOk, TEmpty> {
  if (result.status === 'offline') {
    return result
  }
  return { ...result, cached: true }
}

/** Creates a bounded, TTL-aware cache store shared across Studio metadata lookups. */
export function createMetadataCacheStore(
  options: MetadataCacheStoreOptions = {},
): MetadataCacheStore {
  const okTtlMs = options.okTtlMs ?? DEFAULT_OK_TTL_MS
  const deniedTtlMs = options.deniedTtlMs ?? DEFAULT_DENIED_TTL_MS
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES)
  const now = options.now ?? (() => Date.now())
  const entries = new Map<string, CacheEntry>()
  const inFlight = new Map<string, Promise<MetadataLookupResult<unknown, unknown>>>()

  return {
    now,
    inFlight,
    get<TOk, TEmpty = TOk>(key: string): MetadataLookupResult<TOk, TEmpty> | undefined {
      const hit = entries.get(key)
      if (!hit) {
        return undefined
      }
      if (now() >= hit.expiresAtMs) {
        entries.delete(key)
        return undefined
      }
      entries.delete(key)
      entries.set(key, hit)
      return asCachedResult(hit.value as MetadataLookupResult<TOk, TEmpty>)
    },
    set<TOk, TEmpty = TOk>(key: string, result: MetadataLookupResult<TOk, TEmpty>): void {
      if (result.status === 'offline') {
        return
      }
      const ttl = result.status === 'denied' ? deniedTtlMs : okTtlMs
      if (ttl <= 0) {
        return
      }
      entries.delete(key)
      entries.set(key, {
        scopeKey: result.scopeKey,
        expiresAtMs: now() + ttl,
        value: result as MetadataLookupResult<unknown, unknown>,
      })
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value
        if (oldest === undefined) {
          break
        }
        entries.delete(oldest)
      }
    },
    invalidate(scopeKey?: string): void {
      if (scopeKey === undefined) {
        entries.clear()
        return
      }
      for (const [key, entry] of entries) {
        if (entry.scopeKey === scopeKey) {
          entries.delete(key)
        }
      }
    },
    clear(): void {
      entries.clear()
      inFlight.clear()
    },
    size(): number {
      return entries.size
    },
  }
}

interface ClassifiedError {
  readonly kind: 'denied' | 'offline'
  readonly code?: MetadataDeniedCode | undefined
  readonly message: string
}

function pushUniqueMessage(out: string[], candidate: string): void {
  const clean = candidate.trim()
  if (clean === '') {
    return
  }
  const lower = clean.toLowerCase()
  for (let i = 0; i < out.length; i += 1) {
    const existing = out[i]
    if (existing === undefined) {
      continue
    }
    const existingLower = existing.toLowerCase()
    if (existingLower === lower || existingLower.includes(lower)) {
      return
    }
    if (lower.includes(existingLower)) {
      out[i] = clean
      return
    }
  }
  out.push(clean)
}

function collectErrorArrayMessages(raw: unknown, out: string[]): void {
  if (!Array.isArray(raw)) {
    return
  }
  for (const item of raw) {
    if (typeof item === 'string') {
      pushUniqueMessage(out, item)
      continue
    }
    if (!isRecord(item)) {
      continue
    }
    const parts = [
      readTrimmed(item['TITLE']),
      readTrimmed(item['DESC']),
      readTrimmed(item['MOBILE']),
      readTrimmed(item['message']),
    ].filter((part) => part !== '')
    if (parts.length > 0) {
      pushUniqueMessage(out, parts.join(': '))
    }
  }
}

function collectReplyErrorMessages(reply: unknown, formPrefix: string): string[] {
  const messages: string[] = []
  if (isRecord(reply)) {
    const errorDetails = reply['errorDetails']
    if (isRecord(errorDetails)) {
      collectErrorArrayMessages(errorDetails['errors'], messages)
      collectErrorArrayMessages(errorDetails['sysErrors'], messages)
    }
    collectErrorArrayMessages(reply['sysErrors'], messages)
    collectErrorArrayMessages(reply['errors'], messages)
    const formNode = findFormNode(reply, formPrefix)
    if (formNode) {
      collectErrorArrayMessages(formNode['errors'], messages)
    }
  }
  if (messages.length === 0) {
    const topMsg = extractAisErrorMessage(reply)
    if (topMsg) {
      pushUniqueMessage(messages, topMsg)
    }
  }
  return messages
}

function classifyErrorMessage(message: string): ClassifiedError {
  if (SESSION_EXPIRED_PATTERN.test(message)) {
    return { kind: 'denied', code: 'SESSION_EXPIRED', message }
  }
  if (SECURITY_DENIED_PATTERN.test(message)) {
    return { kind: 'denied', code: 'SECURITY_DENIED', message }
  }
  return { kind: 'offline', message }
}

/** Classifies error envelopes inside an HTTP 200 AIS Data Service reply. */
export function classifyMetadataReplyError(
  reply: unknown,
  formPrefix: string,
): ClassifiedError | undefined {
  if (isInvalidAisTokenReply(reply)) {
    return {
      kind: 'denied',
      code: 'SESSION_EXPIRED',
      message: 'EnterpriseOne AIS session expired — sign in again to load live metadata.',
    }
  }
  const messages = collectReplyErrorMessages(reply, formPrefix)
  if (messages.length === 0) {
    return undefined
  }
  const combined = messages.join(' · ')
  return classifyErrorMessage(combined)
}

/** Classifies thrown transport, timeout, HTTP 401/403/444, or session errors. */
export function classifyMetadataThrownError(caught: unknown): ClassifiedError {
  const message =
    caught instanceof Error && caught.message.trim() !== ''
      ? caught.message.trim()
      : 'Could not reach EnterpriseOne AIS metadata service.'
  if (caught instanceof AisSessionExpiredError) {
    return { kind: 'denied', code: 'SESSION_EXPIRED', message }
  }
  return classifyErrorMessage(message)
}

function findFormNode(
  record: Record<string, unknown>,
  formPrefix: string,
): Record<string, unknown> | undefined {
  const direct = record[formPrefix]
  if (isRecord(direct)) {
    return direct
  }
  for (const [key, value] of Object.entries(record)) {
    if (key.startsWith(formPrefix) && isRecord(value)) {
      return value
    }
    if (isRecord(value) && isRecord(value[formPrefix])) {
      return value[formPrefix]
    }
  }
  return undefined
}

function extractBrowseRows(reply: unknown, formPrefix: string): Record<string, unknown>[] {
  if (!isRecord(reply)) {
    return []
  }
  const node = findFormNode(reply, formPrefix)
  if (!node || !isRecord(node['data']) || !isRecord(node['data']['gridData'])) {
    return []
  }
  const rowset = node['data']['gridData']['rowset']
  return Array.isArray(rowset) ? rowset.filter(isRecord) : []
}

function firstRowValue(row: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    if (row[key] !== undefined && row[key] !== null) {
      return row[key]
    }
  }
  return undefined
}

function makeUdcOption(code: string, description: string, description2: string): UdcOption {
  return description2 === '' ? { code, description } : { code, description, description2 }
}

function parseUdcRow(row: Record<string, unknown>): UdcOption | undefined {
  const rawKey = firstRowValue(row, ['F0005_KY', 'KY', 'code'])
  const code = readTrimmed(rawKey)
  const description = readTrimmed(firstRowValue(row, ['F0005_DL01', 'DL01', 'description']))
  const description2 = readTrimmed(firstRowValue(row, ['F0005_DL02', 'DL02']))
  if (code !== '') {
    return makeUdcOption(code, description || code, description2)
  }
  if (typeof rawKey === 'string' && rawKey.length > 0 && description !== '') {
    return makeUdcOption(' ', description, description2)
  }
  return undefined
}

function parseUdcRows(rows: readonly Record<string, unknown>[]): UdcOption[] {
  const seen = new Set<string>()
  const out: UdcOption[] = []
  for (const row of rows) {
    const parsed = parseUdcRow(row)
    if (parsed !== undefined && !seen.has(parsed.code)) {
      seen.add(parsed.code)
      out.push(parsed)
    }
  }
  return out
}

function mapJdeDataTypeToFieldKind(
  dtat: string,
  hasUdc: boolean,
  builtinKind?: FormFieldSpec['kind'],
): FormFieldSpec['kind'] {
  if (builtinKind === 'quantity' || builtinKind === 'scan') {
    return builtinKind
  }
  if (hasUdc) {
    return 'select'
  }
  if (dtat === '11' || dtat.toUpperCase() === 'DATE') {
    return 'date'
  }
  if (dtat === '9' || dtat.toUpperCase() === 'NUMERIC') {
    return 'number'
  }
  return builtinKind ?? 'text'
}

function parsePositiveInt(raw: unknown, fallback: number): number {
  const parsed = Number.parseInt(readTrimmed(raw), 10)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

function parseNonNegativeInt(raw: unknown): number | undefined {
  const parsed = Number.parseInt(readTrimmed(raw), 10)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined
}

function resolveDdUdc(
  row: Record<string, unknown>,
  builtin: JdeDataDictionaryEntry | undefined,
): JdeDataDictionaryEntry['udc'] {
  const sy = readTrimmed(firstRowValue(row, ['F9210_SY', 'SY'])).toUpperCase()
  const rt = readTrimmed(firstRowValue(row, ['F9210_RT', 'RT'])).toUpperCase()
  if (sy !== '' && rt !== '') {
    return { productCode: sy, userDefinedCodes: rt }
  }
  return builtin?.udc
}

function resolveDdDecimals(
  fieldKind: FormFieldSpec['kind'],
  row: Record<string, unknown>,
  builtin: JdeDataDictionaryEntry | undefined,
): number | undefined {
  if (fieldKind !== 'number' && fieldKind !== 'quantity') {
    return undefined
  }
  return parseNonNegativeInt(firstRowValue(row, ['F9210_CDEC', 'CDEC'])) ?? builtin?.decimals
}

function firstNonEmpty(values: readonly (string | undefined)[]): string {
  for (const val of values) {
    if (val !== undefined && val !== '') {
      return val
    }
  }
  return ''
}

function buildDdEntryFromRow(
  alias: string,
  row: Record<string, unknown>,
  jargonLabel: string | undefined,
  builtin: JdeDataDictionaryEntry | undefined,
): JdeDataDictionaryEntry {
  const dtat = readTrimmed(firstRowValue(row, ['F9210_DTAT', 'F9200_DTAT', 'DTAT']))
  const udc = resolveDdUdc(row, builtin)
  const rawDesc = readTrimmed(
    firstRowValue(row, ['F9210_OWDI', 'F9200_DSCA', 'OWDI', 'DSCA', 'DL01']),
  )
  const label = firstNonEmpty([jargonLabel, rawDesc, builtin?.label, alias])
  const fieldKind = mapJdeDataTypeToFieldKind(dtat, udc !== undefined, builtin?.fieldKind)
  const maxLength = parsePositiveInt(
    firstRowValue(row, ['F9210_DTAS', 'DTAS']),
    builtin?.maxLength ?? 40,
  )
  const decimals = resolveDdDecimals(fieldKind, row, builtin)
  const description = firstNonEmpty([
    rawDesc,
    builtin?.description,
    `JD Edwards Data Dictionary item ${alias}`,
  ])
  const sampleValue = firstNonEmpty([
    builtin?.sampleValue,
    fieldKind === 'date' ? '2026-12-01' : '',
  ])
  return {
    alias,
    label,
    description,
    fieldKind,
    maxLength,
    ...(decimals !== undefined ? { decimals } : {}),
    ...(builtin?.preserveLeadingZeros ? { preserveLeadingZeros: true } : {}),
    ...(udc ? { udc } : {}),
    sampleValue,
  }
}

function mapF9860ObjectKind(
  funo: string,
  objectName: string,
): JdeObjectCatalogEntry['kind'] | undefined {
  const upper = funo.toUpperCase()
  if (upper === 'TBLE') {
    return 'table'
  }
  if (upper === 'BSVW') {
    return 'view'
  }
  if (upper === 'APPL') {
    return 'form'
  }
  if (upper === '' && objectName.startsWith('F')) {
    return 'table'
  }
  if (upper === '' && objectName.startsWith('V')) {
    return 'view'
  }
  if (upper === '' && objectName.startsWith('P')) {
    return 'form'
  }
  return undefined
}

function parseF9860Row(
  row: Record<string, unknown>,
  objectKind: 'all' | 'table' | 'view' | 'form',
  builtinByName: ReadonlyMap<string, JdeObjectCatalogEntry>,
): JdeObjectCatalogEntry | undefined {
  const objectName = readTrimmed(firstRowValue(row, ['F9860_OBNM', 'OBNM'])).toUpperCase()
  const kind = mapF9860ObjectKind(
    readTrimmed(firstRowValue(row, ['F9860_FUNO', 'FUNO'])),
    objectName,
  )
  if (objectName === '' || kind === undefined) {
    return undefined
  }
  if (objectKind !== 'all' && kind !== objectKind) {
    return undefined
  }
  const builtin = builtinByName.get(objectName)
  const title = firstNonEmpty([
    readTrimmed(firstRowValue(row, ['F9860_MD', 'MD'])),
    builtin?.title,
    objectName,
  ])
  const systemCode = firstNonEmpty([
    readTrimmed(firstRowValue(row, ['F9860_SY', 'SY'])),
    builtin?.systemCode,
    '00',
  ])
  const description = firstNonEmpty([
    builtin?.description,
    `EnterpriseOne ${kind} ${objectName} (System ${systemCode})`,
  ])
  return {
    objectName,
    kind,
    title,
    systemCode,
    ...(builtin?.returnControlIDs ? { returnControlIDs: builtin.returnControlIDs } : {}),
    keyFields: builtin?.keyFields ?? [],
    description,
  }
}

function parseF9860Rows(
  rows: readonly Record<string, unknown>[],
  objectKind: 'all' | 'table' | 'view' | 'form',
): JdeObjectCatalogEntry[] {
  const builtinByName = new Map(
    JDE_COMMON_OBJECTS.map((item) => [item.objectName.toUpperCase(), item]),
  )
  const seen = new Set<string>()
  const out: JdeObjectCatalogEntry[] = []
  for (const row of rows) {
    const entry = parseF9860Row(row, objectKind, builtinByName)
    if (entry !== undefined && !seen.has(entry.objectName)) {
      seen.add(entry.objectName)
      out.push(entry)
    }
  }
  return out
}

function buildBrowsePayload(options: {
  readonly targetName: string
  readonly returnControlIDs: string
  readonly maxPageSize: number
  readonly matchType: 'MATCH_ALL' | 'MATCH_ANY'
  readonly conditions: readonly {
    readonly controlId: string
    readonly operator: 'EQUAL' | 'STR_CONTAIN'
    readonly content: string
  }[]
  readonly orderBy?: readonly { readonly column: string; readonly direction: 'ASC' | 'DESC' }[]
}): Record<string, unknown> {
  return {
    targetName: options.targetName,
    targetType: 'table',
    dataServiceType: 'BROWSE',
    outputType: 'GRID_DATA',
    findOnEntry: 'TRUE',
    maxPageSize: String(options.maxPageSize),
    returnControlIDs: options.returnControlIDs,
    ...(options.conditions.length > 0
      ? {
          query: {
            matchType: options.matchType,
            condition: options.conditions.map((cond) => ({
              controlId: cond.controlId,
              operator: cond.operator,
              value: [{ content: cond.content, specialValueId: 'LITERAL' }],
            })),
            ...(options.orderBy ? { orderBy: options.orderBy } : {}),
          },
        }
      : {}),
  }
}

function makeErrorResult<TOk, TEmpty>(
  classified: ClassifiedError,
  scopeKey: string,
  fetchedAtMs: number,
  fallback?: TOk,
): MetadataLookupResult<TOk, TEmpty> {
  if (classified.kind === 'denied') {
    return {
      status: 'denied',
      code: classified.code ?? 'SECURITY_DENIED',
      message: classified.message,
      ...(fallback !== undefined ? { fallback } : {}),
      cached: false,
      fetchedAtMs,
      scopeKey,
    }
  }
  return {
    status: 'offline',
    message: classified.message,
    ...(fallback !== undefined ? { fallback } : {}),
    cached: false,
    fetchedAtMs,
    scopeKey,
  }
}

function filterBuiltinObjects(
  query: string,
  objectKind: 'all' | 'table' | 'view' | 'form',
): readonly JdeObjectCatalogEntry[] {
  const matches = searchJdeObjects(query)
  if (objectKind === 'all') {
    return matches
  }
  return matches.filter((item) => item.kind === objectKind)
}

async function fetchBestEffortJargon(
  client: OrchestrationClient,
  alias: string,
): Promise<string | undefined> {
  try {
    const labels = await fetchJargonLabels(client, [alias])
    const hit = labels[alias]
    return typeof hit === 'string' && hit.trim() !== '' ? hit.trim() : undefined
  } catch {
    return undefined
  }
}

async function executeCachedLookup<TOk, TEmpty>(options: {
  readonly cache: MetadataCacheStore
  readonly cacheKey: string
  readonly forceRefresh: boolean
  readonly run: () => Promise<MetadataLookupResult<TOk, TEmpty>>
}): Promise<MetadataLookupResult<TOk, TEmpty>> {
  if (!options.forceRefresh) {
    const cached = options.cache.get<TOk, TEmpty>(options.cacheKey)
    if (cached !== undefined) {
      return cached
    }
    const existing = options.cache.inFlight.get(options.cacheKey)
    if (existing !== undefined) {
      return (await existing) as MetadataLookupResult<TOk, TEmpty>
    }
  }
  const promise = options
    .run()
    .then((result) => {
      options.cache.set(options.cacheKey, result)
      return result
    })
    .finally(() => {
      if (options.cache.inFlight.get(options.cacheKey) === promise) {
        options.cache.inFlight.delete(options.cacheKey)
      }
    })
  options.cache.inFlight.set(
    options.cacheKey,
    promise as Promise<MetadataLookupResult<unknown, unknown>>,
  )
  return await promise
}

async function runLiveUdcLookup(options: {
  readonly client: OrchestrationClient | undefined
  readonly offline: boolean
  readonly scopeKey: string
  readonly now: () => number
  readonly sy: string
  readonly rt: string
  readonly maxPageSize: number
}): Promise<MetadataLookupResult<readonly UdcOption[]>> {
  const fetchedAtMs = options.now()
  if (options.offline || !options.client?.callAISService) {
    return {
      status: 'offline',
      message: 'Offline mode — connect to EnterpriseOne AIS to load live F0005 UDC values.',
      cached: false,
      fetchedAtMs,
      scopeKey: options.scopeKey,
    }
  }
  const payload = buildBrowsePayload({
    targetName: 'F0005',
    returnControlIDs: 'F0005.KY|F0005.DL01|F0005.DL02',
    maxPageSize: options.maxPageSize,
    matchType: 'MATCH_ALL',
    conditions: [
      { controlId: 'F0005.SY', operator: 'EQUAL', content: options.sy },
      { controlId: 'F0005.RT', operator: 'EQUAL', content: options.rt },
    ],
    orderBy: [{ column: 'F0005.KY', direction: 'ASC' }],
  })
  try {
    const reply = await options.client.callAISService(DATA_SERVICE, payload, {
      version: SERVICE_VERSION_2,
    })
    const replyErr = classifyMetadataReplyError(reply, 'fs_DATABROWSE_F0005')
    if (replyErr !== undefined) {
      return makeErrorResult(replyErr, options.scopeKey, fetchedAtMs)
    }
    const items = parseUdcRows(extractBrowseRows(reply, 'fs_DATABROWSE_F0005'))
    if (items.length === 0) {
      return {
        status: 'empty',
        source: 'live',
        data: [],
        message: `No F0005 entries found for UDC ${options.sy}/${options.rt}.`,
        cached: false,
        fetchedAtMs,
        scopeKey: options.scopeKey,
      }
    }
    return {
      status: 'ok',
      source: 'live',
      data: items,
      cached: false,
      fetchedAtMs,
      scopeKey: options.scopeKey,
    }
  } catch (caught: unknown) {
    return makeErrorResult(classifyMetadataThrownError(caught), options.scopeKey, fetchedAtMs)
  }
}

async function queryDdTableRow(
  client: OrchestrationClient,
  table: 'F9210' | 'F9200',
  alias: string,
): Promise<
  | { readonly ok: true; readonly row: Record<string, unknown> | undefined }
  | { readonly ok: false; readonly error: ClassifiedError }
> {
  const returnControlIDs =
    table === 'F9210'
      ? 'F9210.DTAI|F9210.DTAS|F9210.DTAT|F9210.CDEC|F9210.SY|F9210.RT|F9210.OWDI'
      : 'F9200.DTAI|F9200.SY|F9200.DTAT|F9200.DSCA'
  const payload = buildBrowsePayload({
    targetName: table,
    returnControlIDs,
    maxPageSize: 5,
    matchType: 'MATCH_ALL',
    conditions: [{ controlId: `${table}.DTAI`, operator: 'EQUAL', content: alias }],
  })
  const reply = await client.callAISService?.(DATA_SERVICE, payload, {
    version: SERVICE_VERSION_2,
  })
  const err = classifyMetadataReplyError(reply, `fs_DATABROWSE_${table}`)
  if (err !== undefined) {
    return { ok: false, error: err }
  }
  const rows = extractBrowseRows(reply, `fs_DATABROWSE_${table}`)
  return { ok: true, row: rows[0] }
}

async function runLiveDdLookup(options: {
  readonly client: OrchestrationClient | undefined
  readonly offline: boolean
  readonly scopeKey: string
  readonly now: () => number
  readonly alias: string
}): Promise<MetadataLookupResult<JdeDataDictionaryEntry, undefined>> {
  const fetchedAtMs = options.now()
  const builtin = JDE_DATA_DICTIONARY.find((entry) => entry.alias.toUpperCase() === options.alias)
  if (options.offline || !options.client?.callAISService) {
    return {
      status: 'offline',
      message: builtin
        ? `Offline mode — using built-in Data Dictionary definition for ${options.alias}.`
        : `Offline mode — connect to EnterpriseOne AIS to inspect Data Dictionary alias ${options.alias}.`,
      ...(builtin ? { fallback: builtin } : {}),
      cached: false,
      fetchedAtMs,
      scopeKey: options.scopeKey,
    }
  }
  try {
    const primary = await queryDdTableRow(options.client, 'F9210', options.alias)
    if (!primary.ok) {
      return makeErrorResult(primary.error, options.scopeKey, fetchedAtMs, builtin)
    }
    let matchedRow = primary.row
    if (matchedRow === undefined) {
      const secondary = await queryDdTableRow(options.client, 'F9200', options.alias)
      if (!secondary.ok) {
        return makeErrorResult(secondary.error, options.scopeKey, fetchedAtMs, builtin)
      }
      matchedRow = secondary.row
    }
    if (matchedRow === undefined) {
      return {
        status: 'empty',
        source: 'live',
        data: undefined,
        message: `Data Dictionary alias ${options.alias} was not found in F9210 or F9200.`,
        cached: false,
        fetchedAtMs,
        scopeKey: options.scopeKey,
      }
    }
    const jargonLabel = await fetchBestEffortJargon(options.client, options.alias)
    const entry = buildDdEntryFromRow(options.alias, matchedRow, jargonLabel, builtin)
    return {
      status: 'ok',
      source: 'live',
      data: entry,
      cached: false,
      fetchedAtMs,
      scopeKey: options.scopeKey,
    }
  } catch (caught: unknown) {
    return makeErrorResult(
      classifyMetadataThrownError(caught),
      options.scopeKey,
      fetchedAtMs,
      builtin,
    )
  }
}

async function runLiveCatalogSearch(options: {
  readonly client: OrchestrationClient | undefined
  readonly offline: boolean
  readonly scopeKey: string
  readonly now: () => number
  readonly query: string
  readonly objectKind: 'all' | 'table' | 'view' | 'form'
  readonly maxPageSize: number
}): Promise<MetadataLookupResult<readonly JdeObjectCatalogEntry[]>> {
  const fetchedAtMs = options.now()
  const fallback = filterBuiltinObjects(options.query, options.objectKind)
  if (options.offline || !options.client?.callAISService) {
    return {
      status: 'offline',
      message: 'Offline mode — showing built-in JD Edwards object directory.',
      fallback,
      cached: false,
      fetchedAtMs,
      scopeKey: options.scopeKey,
    }
  }
  const clean = options.query.trim()
  const payload = buildBrowsePayload({
    targetName: 'F9860',
    returnControlIDs: 'F9860.OBNM|F9860.MD|F9860.FUNO|F9860.SY',
    maxPageSize: options.maxPageSize,
    matchType: 'MATCH_ANY',
    conditions:
      clean === ''
        ? []
        : [
            { controlId: 'F9860.OBNM', operator: 'STR_CONTAIN', content: clean.toUpperCase() },
            { controlId: 'F9860.MD', operator: 'STR_CONTAIN', content: clean },
          ],
    orderBy: [{ column: 'F9860.OBNM', direction: 'ASC' }],
  })
  try {
    const reply = await options.client.callAISService(DATA_SERVICE, payload, {
      version: SERVICE_VERSION_2,
    })
    const err = classifyMetadataReplyError(reply, 'fs_DATABROWSE_F9860')
    if (err !== undefined) {
      return makeErrorResult(err, options.scopeKey, fetchedAtMs, fallback)
    }
    const items = parseF9860Rows(
      extractBrowseRows(reply, 'fs_DATABROWSE_F9860'),
      options.objectKind,
    )
    if (items.length === 0) {
      return {
        status: 'empty',
        source: 'live',
        data: [],
        message:
          clean === ''
            ? 'No matching EnterpriseOne objects returned by F9860.'
            : `No EnterpriseOne objects in F9860 matched "${clean}".`,
        cached: false,
        fetchedAtMs,
        scopeKey: options.scopeKey,
      }
    }
    return {
      status: 'ok',
      source: 'live',
      data: items,
      cached: false,
      fetchedAtMs,
      scopeKey: options.scopeKey,
    }
  } catch (caught: unknown) {
    return makeErrorResult(
      classifyMetadataThrownError(caught),
      options.scopeKey,
      fetchedAtMs,
      fallback,
    )
  }
}

/** Creates an on-demand, scope-cached Studio JD Edwards metadata façade. */
export function createStudioJdeMetadataFacade(
  options: StudioJdeMetadataFacadeOptions = {},
): StudioJdeMetadataFacade {
  const scope = resolveMetadataScope(options.enterpriseOne, options.scope)
  const scopeKey = buildMetadataScopeKey(scope)
  const cache =
    options.cache ??
    createMetadataCacheStore({
      okTtlMs: options.okTtlMs,
      deniedTtlMs: options.deniedTtlMs,
      maxEntries: options.maxEntries,
      now: options.now,
    })
  const offline = options.offline === true
  const client = options.enterpriseOne?.client

  return {
    scope,
    scopeKey,
    async lookupUdcValues(productCode, userDefinedCodes, lookupOpts = {}) {
      const sy = productCode.trim().toUpperCase()
      const rt = userDefinedCodes.trim().toUpperCase()
      if (sy === '' || rt === '') {
        return {
          status: 'empty',
          source: 'live',
          data: [],
          message: 'Enter both a UDC Product Code (SY) and User Defined Code (RT).',
          cached: false,
          fetchedAtMs: cache.now(),
          scopeKey,
        }
      }
      const maxPageSize = Math.min(Math.max(1, lookupOpts.maxPageSize ?? 200), 500)
      const cacheKey = `${scopeKey}::udc::${sy}/${rt}::${maxPageSize}`
      return await executeCachedLookup({
        cache,
        cacheKey,
        forceRefresh: lookupOpts.forceRefresh === true,
        run: () =>
          runLiveUdcLookup({ client, offline, scopeKey, now: cache.now, sy, rt, maxPageSize }),
      })
    },
    async lookupDataDictionaryAlias(alias, lookupOpts = {}) {
      const cleanAlias = alias.trim().toUpperCase()
      if (cleanAlias === '') {
        return {
          status: 'empty',
          source: 'live',
          data: undefined,
          message: 'Enter a JD Edwards Data Dictionary alias (for example LOTS or MCU).',
          cached: false,
          fetchedAtMs: cache.now(),
          scopeKey,
        }
      }
      const cacheKey = `${scopeKey}::dd::${cleanAlias}`
      return await executeCachedLookup({
        cache,
        cacheKey,
        forceRefresh: lookupOpts.forceRefresh === true,
        run: () =>
          runLiveDdLookup({ client, offline, scopeKey, now: cache.now, alias: cleanAlias }),
      })
    },
    async searchCatalogObjects(query, searchOpts = {}) {
      const clean = query.trim()
      const objectKind = searchOpts.objectKind ?? 'all'
      const maxPageSize = Math.min(Math.max(1, searchOpts.maxPageSize ?? 40), 200)
      const cacheKey = `${scopeKey}::f9860::${objectKind}::${clean.toUpperCase()}::${maxPageSize}`
      return await executeCachedLookup({
        cache,
        cacheKey,
        forceRefresh: searchOpts.forceRefresh === true,
        run: () =>
          runLiveCatalogSearch({
            client,
            offline,
            scopeKey,
            now: cache.now,
            query: clean,
            objectKind,
            maxPageSize,
          }),
      })
    },
    invalidate(targetScopeKey?: string): void {
      cache.invalidate(targetScopeKey ?? scopeKey)
    },
    clear(): void {
      cache.clear()
    },
    getCacheSize(): number {
      return cache.size()
    },
  }
}
