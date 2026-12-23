import { assertNever } from './assert.ts'
import { isJdeConfigurationError, JdeConfigurationError, JdeError } from './errors.ts'
import {
  hasCompleteSuccessStructure,
  hasMutationAckStructure,
  isMutationConfirmationEvidence,
  meetsMutationEvidence,
} from './grid.ts'
import type { JdeBrowseGrid } from './grid.ts'
import { settleReplyError, RESPONSE_BYTES_MAX } from './reply.ts'
import type { JdeOperationEffect, JdeReplyClassification, JdeReplyPolicy } from './reply.ts'
import { inspectReply, isPlainRecord, ownField } from './reply-scan.ts'
import { isStandardSchema, validateSync } from './standard-schema.ts'
import type { StandardSchemaV1, StandardSchemaV1Issue } from './standard-schema.ts'

/**
 * Wire payload encoding accepted by JD Edwards AIS orchestrations.
 *
 * @public
 */
export type JdeWireEncoding = 'tuples' | 'fields' | 'repeating' | 'inputs'

export type { JdeOperationEffect }

/**
 * Declarative JD Edwards orchestration contract backed by synchronous Standard Schema v1 validators.
 *
 * @public
 */
export interface JdeOperation<Input = unknown, Output = unknown> {
  readonly path: `orchestrator/${string}` | `v3/orchestrator/${string}`
  readonly inputs: StandardSchemaV1<Input, unknown>
  readonly response: StandardSchemaV1<unknown, Output>
  readonly effect: JdeOperationEffect
  readonly encoding: JdeWireEncoding
  readonly responseBytesMax: number
  /** True when the caller requires the transport to enforce this limit. */
  readonly responseBytesMaxExplicit?: boolean | undefined
  /** Additional raw reply criteria. Paths use dot-separated own fields. */
  readonly confirmationEvidence?:
    | Partial<{
        readonly requiredKeys: readonly string[]
        /** Positive integer count, read from affectedRows unless overridden. */
        readonly minAffectedRows: number
        readonly affectedRowsPath: string
        readonly expectFields: Readonly<Record<string, string | number | boolean | null>>
        /** A reply alone cannot confirm a mutation that requires a separate read. */
        readonly requireReadback: true
      }>
    | undefined
  confirmsMutation?(value: Output): boolean
  readonly businessMessage?: ((reply: unknown) => string | undefined) | undefined
  readonly domainExceptions?: readonly string[] | undefined
  readonly recoveryGrids?: readonly JdeBrowseGrid[] | undefined
  /** A mutation that can commit part of its input before JDE rejects the rest. */
  readonly partialCommit?: boolean | ((input: Input) => boolean) | undefined
}

/**
 * Additional required business evidence on a mutation acknowledgement.
 *
 * @public
 */
export type JdeMutationConfirmationEvidence = NonNullable<JdeOperation['confirmationEvidence']>

/**
 * Definition options accepted by {@link defineOperation}.
 *
 * @public
 */
export interface DefineOperationOptions<Input = unknown, Output = unknown> {
  readonly path: `orchestrator/${string}` | `v3/orchestrator/${string}`
  readonly inputs: StandardSchemaV1<Input, unknown>
  readonly response: StandardSchemaV1<unknown, Output>
  readonly effect?: JdeOperationEffect | undefined
  readonly encoding?: JdeWireEncoding | undefined
  readonly responseBytesMax?: number | undefined
  readonly confirmationEvidence?: JdeMutationConfirmationEvidence | undefined
  /** Positive write evidence in the validated response of a complete mutation reply. */
  readonly confirmsMutation?: ((value: NoInfer<Output>) => boolean) | undefined
  readonly businessMessage?: ((reply: unknown) => string | undefined) | undefined
  readonly domainExceptions?: readonly string[] | undefined
  readonly recoveryGrids?: readonly JdeBrowseGrid[] | undefined
  readonly partialCommit?: boolean | ((input: NoInfer<Input>) => boolean) | undefined
}

/**
 * Discriminated result of {@link decodeOperationResponse}.
 *
 * @public
 */
export type DecodeOperationResult<Output> =
  | {
      readonly outcome: 'confirmed'
      readonly value: Output
      readonly reply: JdeReplyClassification
    }
  | {
      readonly outcome: 'rejected'
      readonly error: JdeError
      readonly reply: JdeReplyClassification
    }
  | {
      readonly outcome: 'uncertain'
      readonly error: JdeError
      readonly reply: JdeReplyClassification
    }

/**
 * Options for `parseAisEndpoint`.
 *
 * @public
 */
export interface ParseAisEndpointOptions {
  /** Only enable for local dev proxies or simulators; production deployments require HTTPS. */
  readonly allowInsecureHttp?: boolean | undefined
  /** Permit same-origin relative proxy paths such as `/api/studio` or `/ais`. */
  readonly allowRelative?: boolean | undefined
}

/**
 * AIS orchestration URL version selector.
 *
 * @public
 */
export type AisOrchestrationVersion = 'auto' | 'v2' | 'v3'

/**
 * Options for {@link mapAisServiceUrl}.
 *
 * @public
 */
export interface MapAisServiceUrlOptions {
  readonly version?: string | undefined
  readonly path?: readonly string[] | undefined
}

/**
 * Single name/value tuple in Oracle's standard orchestration `inputs` array.
 *
 * @public
 */
export interface NameValue {
  readonly name: string
  readonly value: string
}

/**
 * Oracle standard orchestration request payload wrapping named input tuples.
 *
 * @public
 */
export interface InputsPayload {
  readonly inputs: readonly NameValue[]
}

const OPERATION_PATH_RE = /^(?:v3\/)?orchestrator\/[A-Za-z0-9_-]+$/
const RESERVED_FIELDS: readonly string[] = [
  'appVersion',
  'deviceName',
  'token',
  'inputs',
  'detailInputs',
]
const REPEATING_GRID_NAME = 'GridData'
const VALID_SERVICE_VERSIONS: ReadonlySet<string> = new Set(['v1', 'v2', 'v3'])

function formatIssues(issues: readonly StandardSchemaV1Issue[]): string {
  const first = issues[0]
  return first ? first.message : 'Schema validation failed.'
}

function hasRequiredMutationStructure(raw: unknown, domainEvidence: boolean): boolean {
  if (domainEvidence) {
    return isPlainRecord(raw) && Object.keys(raw).length > 0 && hasCompleteSuccessStructure(raw)
  }
  return hasMutationAckStructure(raw)
}

function assertValidOperationConfig<Input, Output>(
  options: DefineOperationOptions<Input, Output>,
  responseBytesMax: number,
): void {
  if (
    !OPERATION_PATH_RE.test(options.path) ||
    !Number.isSafeInteger(responseBytesMax) ||
    responseBytesMax < 1 ||
    responseBytesMax > RESPONSE_BYTES_MAX
  ) {
    throw new JdeConfigurationError(`Invalid JDE operation configuration for "${options.path}".`)
  }
  if (!isStandardSchema(options.inputs) || !isStandardSchema(options.response)) {
    throw new JdeConfigurationError(
      `Operation "${options.path}" requires Standard Schema v1 inputs and response validators.`,
    )
  }
}

function freezeEvidence(
  evidence: JdeMutationConfirmationEvidence,
): JdeMutationConfirmationEvidence {
  if (!isMutationConfirmationEvidence(evidence)) {
    throw new JdeConfigurationError('Invalid JDE mutation confirmation evidence.')
  }
  return Object.freeze({
    ...evidence,
    ...(evidence.requiredKeys && { requiredKeys: Object.freeze([...evidence.requiredKeys]) }),
    ...(evidence.expectFields && { expectFields: Object.freeze({ ...evidence.expectFields }) }),
  })
}

/**
 * Validates and freezes a JD Edwards orchestration operation contract.
 * Throws {@link JdeConfigurationError} if path, schemas, or byte bounds are invalid.
 *
 * @public
 */
export function defineOperation<Input, Output>(
  options: DefineOperationOptions<Input, Output>,
): JdeOperation<Input, Output> {
  const responseBytesMax = options.responseBytesMax ?? RESPONSE_BYTES_MAX
  assertValidOperationConfig(options, responseBytesMax)
  const operation: JdeOperation<Input, Output> = {
    path: options.path,
    inputs: options.inputs,
    response: options.response,
    effect: options.effect ?? 'read',
    encoding: options.encoding ?? 'tuples',
    responseBytesMax,
    responseBytesMaxExplicit: options.responseBytesMax !== undefined,
    ...(options.confirmationEvidence !== undefined
      ? { confirmationEvidence: freezeEvidence(options.confirmationEvidence) }
      : {}),
    ...(options.confirmsMutation !== undefined
      ? { confirmsMutation: options.confirmsMutation }
      : {}),
    ...(options.businessMessage !== undefined ? { businessMessage: options.businessMessage } : {}),
    ...(options.domainExceptions !== undefined
      ? { domainExceptions: Object.freeze([...options.domainExceptions]) }
      : {}),
    ...(options.recoveryGrids !== undefined
      ? { recoveryGrids: Object.freeze([...options.recoveryGrids]) }
      : {}),
    ...(options.partialCommit !== undefined ? { partialCommit: options.partialCommit } : {}),
  }
  return Object.freeze(operation)
}

function isInputRecord(value: unknown): value is Record<string, unknown> {
  if (!isPlainRecord(value)) {
    return false
  }
  const prototype = Reflect.getPrototypeOf(value)
  if (prototype === null || prototype === Object.prototype) {
    return true
  }
  // A plain object from another realm has that realm's native Object constructor.
  const constructor = ownField(prototype, 'constructor')
  return (
    Reflect.getPrototypeOf(prototype) === null &&
    typeof constructor === 'function' &&
    Function.prototype.toString.call(constructor) === Function.prototype.toString.call(Object)
  )
}

function encodeTuples<Value>(
  fields: Readonly<Record<string, Value>>,
): readonly { readonly name: string; readonly value: Value }[] {
  return Object.entries(fields).map(([name, value]) => ({ name, value }))
}

function hasNoReservedFields(fields: Record<string, unknown>): boolean {
  return RESERVED_FIELDS.every((key) => !Object.hasOwn(fields, key))
}

function encodeRepeatingPayload(data: unknown, path: string): Record<string, unknown> {
  if (!isInputRecord(data)) {
    throw new JdeConfigurationError(`Repeating inputs for "${path}" must be an object.`)
  }
  const keys = Object.keys(data)
  if (keys.length !== 2 || !Object.hasOwn(data, 'header') || !Object.hasOwn(data, 'rows')) {
    throw new JdeConfigurationError(
      `Repeating inputs for "${path}" must contain only "header" and "rows".`,
    )
  }
  const header = ownField(data, 'header')
  const rows = ownField(data, 'rows')
  if (!isInputRecord(header) || !Array.isArray(rows) || !rows.every(isInputRecord)) {
    throw new JdeConfigurationError(
      `Repeating inputs for "${path}" require object "header" and object-array "rows".`,
    )
  }
  return {
    detailInputs: [
      {
        name: REPEATING_GRID_NAME,
        repeatingInputs: rows.map((row) => ({ inputs: encodeTuples(row) })),
      },
    ],
    inputs: encodeTuples(header),
  }
}

/**
 * Synchronously validates and encodes operation inputs into the JD Edwards wire payload shape.
 * Throws {@link JdeConfigurationError} (`dispatch: 'not-sent'`) on invalid inputs or async schemas.
 *
 * @public
 */
export function encodeOperationInputs<Input>(
  operation: JdeOperation<Input, unknown>,
  input: NoInfer<Input>,
): Record<string, unknown> {
  let validated
  try {
    validated = validateSync(operation.inputs, input, `${operation.path} inputs`)
  } catch (cause) {
    if (isJdeConfigurationError(cause)) {
      throw cause
    }
    throw new JdeConfigurationError(`Input validation failed for "${operation.path}".`, { cause })
  }
  if (validated.issues !== undefined) {
    throw new JdeConfigurationError(
      `Invalid inputs for "${operation.path}": ${formatIssues(validated.issues)}`,
    )
  }
  const data = validated.value
  switch (operation.encoding) {
    case 'fields': {
      if (!isInputRecord(data) || !hasNoReservedFields(data)) {
        throw new JdeConfigurationError(
          `Field inputs for "${operation.path}" must be a plain object without reserved metadata keys.`,
        )
      }
      return { ...data }
    }
    case 'tuples': {
      if (!isInputRecord(data)) {
        throw new JdeConfigurationError(
          `Tuple inputs for "${operation.path}" must be a plain object.`,
        )
      }
      return { inputs: encodeTuples(data) }
    }
    case 'repeating':
      return encodeRepeatingPayload(data, operation.path)
    case 'inputs':
      return { inputs: data }
    default:
      return assertNever(operation.encoding)
  }
}

function makeReplyError(
  code: 'expired' | 'rejected' | 'uncertain' | 'protocol',
  reply: JdeReplyClassification,
  cause?: unknown,
): JdeError {
  return new JdeError(code, {
    dispatch: 'sent',
    cause,
    ...(reply.message !== undefined ? { businessMessage: reply.message } : {}),
    ...(reply.domainCode !== undefined ? { domainCode: reply.domainCode } : {}),
  })
}

function decodeSchemaResponse<Input, Output>(
  operation: JdeOperation<Input, Output>,
  raw: unknown,
  reply: JdeReplyClassification,
): DecodeOperationResult<Output> {
  if (
    operation.effect === 'mutation' &&
    (!hasRequiredMutationStructure(raw, operation.confirmsMutation !== undefined) ||
      !meetsMutationEvidence(raw, operation.confirmationEvidence))
  ) {
    return {
      outcome: 'uncertain',
      error: new JdeError('uncertain', {
        dispatch: 'sent',
        message: 'JD Edwards mutation reply lacked positive confirmation evidence.',
      }),
      reply,
    }
  }
  try {
    const validated = validateSync(operation.response, raw, `${operation.path} response`)
    if (validated.issues !== undefined) {
      return {
        outcome: 'uncertain',
        error: new JdeError(operation.effect === 'mutation' ? 'uncertain' : 'protocol', {
          dispatch: 'sent',
          message: formatIssues(validated.issues),
        }),
        reply,
      }
    }
    const value = validated.value
    if (
      operation.effect === 'mutation' &&
      operation.confirmsMutation !== undefined &&
      operation.confirmsMutation(value) !== true
    ) {
      return { outcome: 'uncertain', error: makeReplyError('uncertain', reply), reply }
    }
    return { outcome: 'confirmed', value, reply }
  } catch (err: unknown) {
    if (operation.effect === 'mutation') {
      return {
        outcome: 'uncertain',
        error: new JdeError('uncertain', {
          dispatch: 'sent',
          cause: err,
        }),
        reply,
      }
    }
    if (isJdeConfigurationError(err)) {
      throw err
    }
    return {
      outcome: 'uncertain',
      error: new JdeError('protocol', { dispatch: 'sent', cause: err }),
      reply,
    }
  }
}

/**
 * Classifies and decodes a JD Edwards orchestration response.
 * For `mutation` operations, any response-side schema validation failure, incomplete envelope,
 * warning, expiry, or async schema error settles as `outcome: 'uncertain'` — never `'rejected'`.
 *
 * @public
 */
export function decodeOperationResponse<Input, Output>(
  operation: JdeOperation<Input, Output>,
  raw: unknown,
  partialCommit: PartialCommitEvidence = { partial: Boolean(operation.partialCommit) },
): DecodeOperationResult<Output> {
  const policy: JdeReplyPolicy = {
    ...(operation.businessMessage !== undefined
      ? { businessMessage: operation.businessMessage }
      : {}),
    ...(operation.domainExceptions !== undefined
      ? { domainExceptions: operation.domainExceptions }
      : {}),
  }
  const { reply, ambiguousError } = inspectReply(raw, policy)
  switch (reply.status) {
    case 'expired':
      return {
        outcome: operation.effect === 'mutation' ? 'uncertain' : 'rejected',
        error: makeReplyError('expired', reply),
        reply,
      }
    case 'error': {
      const outcome = settleReplyError(raw, operation.effect, ambiguousError, partialCommit.partial)
      return { outcome, error: makeReplyError(outcome, reply, partialCommit.cause), reply }
    }
    case 'warning':
      return {
        outcome: 'uncertain',
        error: makeReplyError('uncertain', reply, partialCommit.cause),
        reply,
      }
    case 'invalid':
      return {
        outcome: 'uncertain',
        error: makeReplyError(
          operation.effect === 'mutation' ? 'uncertain' : 'protocol',
          reply,
          partialCommit.cause,
        ),
        reply,
      }
    case 'ok':
      return decodeSchemaResponse(operation, raw, reply)
    default:
      return assertNever(reply.status)
  }
}

/**
 * Whether a prefix may commit, with the original exception if the attempt's policy threw.
 *
 * @public
 */
export interface PartialCommitEvidence {
  readonly partial: boolean
  readonly cause?: unknown
}

/**
 * Evaluates a mutation's partial commit policy on the input to one attempt.
 * If the predicate cannot establish atomicity, assume a prefix may commit.
 *
 * @public
 */
export function evaluatePartialCommit<Input>(
  policy: JdeOperation<Input>['partialCommit'],
  input: Input,
): PartialCommitEvidence {
  try {
    return { partial: typeof policy === 'function' ? policy(input) !== false : policy === true }
  } catch (cause) {
    return { partial: true, cause }
  }
}

/**
 * Predicate for `partialCommit`: a repeating write with more than one row can commit earlier
 * rows before JD Edwards rejects a later row.
 *
 * @public
 */
export function commitsRowsSeparately(input: { readonly rows: readonly unknown[] }): boolean {
  return input.rows.length > 1
}

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) {
      return true
    }
  }
  return false
}

const ABSOLUTE_URL_RE = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/]+)(\/.*)?$/
const IPV6_AUTHORITY_RE = /^(\[[0-9A-Fa-f:.]+\])(?::(\d+))?$/
const HOST_AUTHORITY_RE = /^([A-Za-z0-9.-]+)(?::(\d+))?$/

function validatePort(portText: string | undefined, scheme: string): string {
  if (portText === undefined) {
    return ''
  }
  const port = Number(portText)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new JdeConfigurationError('AIS endpoint contains an invalid port.')
  }
  if ((scheme === 'https' && port === 443) || (scheme === 'http' && port === 80)) {
    return ''
  }
  return `:${port}`
}

function isIpv6Literal(address: string): boolean {
  // An IPv4 suffix occupies the final two 16-bit groups.
  if (address.includes('.')) {
    const start = address.lastIndexOf(':') + 1
    const octets = address.slice(start).split('.')
    if (
      octets.length !== 4 ||
      !octets.every((octet) => /^(0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255)
    ) {
      return false
    }
    address = address.slice(0, start) + '0:0'
  }
  const halves = address.split('::')
  const groups = halves.flatMap((half) => (half === '' ? [] : half.split(':')))
  return (
    groups.every((group) => /^[\da-f]{1,4}$/i.test(group)) &&
    (halves.length === 1 ? groups.length === 8 : halves.length === 2 && groups.length < 8)
  )
}

function normalizeAuthority(authority: string, scheme: string): string {
  if (authority.includes('@')) {
    throw new JdeConfigurationError('AIS endpoint must not embed credentials.')
  }
  const ipv6 = IPV6_AUTHORITY_RE.exec(authority)
  if (ipv6?.[1] !== undefined) {
    if (!isIpv6Literal(ipv6[1].slice(1, -1))) {
      throw new JdeConfigurationError('AIS endpoint is not a valid URL.')
    }
    return `${ipv6[1].toLowerCase()}${validatePort(ipv6[2], scheme)}`
  }
  const hostMatch = HOST_AUTHORITY_RE.exec(authority)
  if (hostMatch === null || hostMatch[1] === undefined) {
    throw new JdeConfigurationError('AIS endpoint is not a valid URL.')
  }
  const host = hostMatch[1]
  if (host === '' || host.startsWith('.') || host.endsWith('.') || host.includes('..')) {
    throw new JdeConfigurationError('AIS endpoint is not a valid URL.')
  }
  return `${host.toLowerCase()}${validatePort(hostMatch[2], scheme)}`
}

function normalizeEndpointPath(path: string): string {
  if (path.split('/').some((segment) => /^(?:\.|%2e){2}$/i.test(segment))) {
    throw new JdeConfigurationError('AIS endpoint must not contain path traversal segments.')
  }
  return path.replace(/\/+$/, '')
}

function parseAbsoluteEndpoint(trimmed: string, options: ParseAisEndpointOptions): string {
  const match = ABSOLUTE_URL_RE.exec(trimmed)
  if (!match?.[1] || !match[2]) {
    throw new JdeConfigurationError('AIS endpoint is not a valid URL.')
  }
  const scheme = match[1].toLowerCase()
  const allowedProtocol =
    scheme === 'https' || (options.allowInsecureHttp === true && scheme === 'http')
  if (!allowedProtocol) {
    throw new JdeConfigurationError('AIS endpoint must use HTTPS.')
  }
  const authority = normalizeAuthority(match[2], scheme)
  const rawPath = match[3] ?? ''
  return `${scheme}://${authority}${normalizeEndpointPath(rawPath)}`
}

/**
 * Validates and normalizes an AIS server base URL without relying on DOM/Node `URL` globals.
 * Rejects embedded credentials, query strings, fragments, control characters, and insecure HTTP
 * unless `allowInsecureHttp` is enabled.
 *
 * @public
 */
export function parseAisEndpoint(raw: string, options: ParseAisEndpointOptions = {}): string {
  const trimmed = raw.trim()
  if (trimmed === '' || hasControlChar(raw) || /[\s\\?#]/.test(trimmed)) {
    throw new JdeConfigurationError(
      'AIS endpoint must be an HTTPS URL without credentials, query parameters, or fragments.',
    )
  }
  if (options.allowRelative === true && trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return normalizeEndpointPath(trimmed) || '/'
  }
  return parseAbsoluteEndpoint(trimmed, options)
}

function normalizeEndpointPrefix(baseUrl: string): string {
  const stripped = baseUrl.replace(/\/+$/, '')
  return stripped.endsWith('/jderest') ? stripped : `${stripped}/jderest`
}

/**
 * Builds a direct AIS orchestration URL. Defaults to `'auto'` (`/jderest/orchestrator/<name>`).
 *
 * @public
 */
export function buildAisOrchestrationUrl(
  baseUrl: string,
  orchestration: string,
  version: AisOrchestrationVersion = 'auto',
): string {
  const clean = orchestration.trim()
  if (
    clean === '' ||
    clean === '.' ||
    clean === '..' ||
    hasControlChar(clean) ||
    /[/\\?#]/.test(clean)
  ) {
    throw new JdeConfigurationError(`Invalid orchestration name: ${orchestration}`)
  }
  const prefix = normalizeEndpointPrefix(baseUrl)
  if (version === 'auto') {
    return `${prefix}/orchestrator/${encodeURIComponent(clean)}`
  }
  return `${prefix}/${version}/orchestrator/${encodeURIComponent(clean)}`
}

function normalizeServiceSlug(service: string): {
  readonly slug: string
  readonly inferredVersion?: string
  readonly unversioned?: boolean
} {
  const trimmed = service.trim()
  const withoutPrefix = trimmed.replace(/^\//, '').replace(/\.ais$/i, '')
  if (withoutPrefix.toLowerCase() === 'discover') {
    return { slug: 'discover', unversioned: true }
  }
  if (withoutPrefix.toLowerCase() === 'capabilities') {
    return { slug: 'defaultconfig', inferredVersion: 'v2' }
  }
  const versionMatch = /^(v[23])\/(.+)$/i.exec(withoutPrefix)
  if (versionMatch?.[1] && versionMatch[2]) {
    return { slug: versionMatch[2], inferredVersion: versionMatch[1].toLowerCase() }
  }
  return { slug: withoutPrefix }
}

function isServiceSegment(segment: string): boolean {
  // URI path characters and percent escapes, excluding dot segments.
  return (
    /^(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[\da-fA-F]{2})+$/.test(segment) &&
    !segment.includes('..') &&
    !/^(?:\.|%2e){1,2}$/i.test(segment)
  )
}

function encodePathSegments(segments: readonly string[] | undefined): string[] {
  return (segments ?? [])
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '')
    .map((segment) => {
      if (segment === '.' || segment === '..') {
        throw new JdeConfigurationError(`Invalid AIS path segment: ${segment}`)
      }
      return encodeURIComponent(segment)
    })
}

/**
 * Maps a JAS `AISProxy` logical service path (e.g. `/dataservice.ais`, `/discover.ais`,
 * `/capabilities.ais`, `/file/list.ais`) to a direct AIS REST URL under `/jderest/`.
 *
 * @public
 */
export function mapAisServiceUrl(
  baseUrl: string,
  service: string,
  options?: MapAisServiceUrlOptions,
): string {
  const prefix = normalizeEndpointPrefix(baseUrl)
  const { slug, inferredVersion, unversioned } = normalizeServiceSlug(service)
  if (!slug.split('/').every(isServiceSegment)) {
    throw new JdeConfigurationError(`Invalid AIS service path: ${service}`)
  }
  const extraSegments = encodePathSegments(options?.path)
  const path = extraSegments.length > 0 ? `${slug}/${extraSegments.join('/')}` : slug
  if (unversioned) {
    return `${prefix}/${path}`
  }
  const version = options?.version ?? inferredVersion ?? 'v2'
  if (!VALID_SERVICE_VERSIONS.has(version)) {
    throw new JdeConfigurationError(`Unsupported AIS service version: ${version}`)
  }
  return `${prefix}/${version}/${path}`
}

/**
 * Converts a string map into Oracle's standard `{ inputs: [{ name, value }] }` orchestration payload.
 *
 * @public
 */
export function toInputs(values: Readonly<Record<string, string>>): InputsPayload {
  return { inputs: encodeTuples(values) }
}
