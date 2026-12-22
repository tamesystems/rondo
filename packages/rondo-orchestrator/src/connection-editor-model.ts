import { assertNever } from '@tamesystems/rondo-host'

import { isMaskedServerSecret, MASKED_SERVER_SECRET_LABEL } from './connector-editor-model.ts'
import * as IR from './graph-ir.ts'
import { isWriteAllowedEnvironment, type StudioWritePolicy } from './studio-write-client.ts'

export { isMaskedServerSecret, MASKED_SERVER_SECRET_LABEL }

type S = string
type N = number
type B = boolean
type U = unknown
type Rec = Readonly<Record<S, U>>
type Path = readonly IR.WirePathSegment[]
type WP = readonly IR.WirePatch[]
export type ConnectionEditorTabId = 'policy' | 'oauth' | 'proxy' | 'provider'
type SecA = 'password' | 'apiKey' | 'clientSecret'
export type ConnectionSecretFieldId = SecA | 'accessToken' | 'proxyPassword'
type SchemaF = 'connectionType' | 'endpoint' | 'uri' | 'environment' | 'softCodingKey'
type PolicyF = 'timeoutMs' | 'maxRetries' | 'useConnectionSecurity' | 'securityPolicy'
type OAuthF = 'oauthEnabled' | 'grantType' | 'tokenUrl' | 'clientId' | 'scope'
type ProxyF = 'proxyEnabled' | 'proxyHost' | 'proxyPort' | 'proxyUser' | 'nonProxyHosts'
type MappedA = 'role' | 'owner' | 'user' | 'providerType' | 'driverClass'
type MappedF = MappedA | PolicyF | OAuthF | ProxyF
export type ConnectionEditableFieldId = SchemaF | MappedF
export type ConnectionFieldId = ConnectionEditableFieldId | ConnectionSecretFieldId
export type ConnectionSecretTarget =
  | { readonly kind: 'field'; readonly field: ConnectionSecretFieldId }
  | { readonly kind: 'property'; readonly index: N }
export interface ConnectionSecretReplacementInput {
  readonly target: ConnectionSecretTarget
  readonly nextValue: S
  readonly explicitReplace: B
}
export interface ConnectionWriteGuardInput {
  readonly environment: S
  readonly canWriteInEnvironment: B
  readonly readOnly: B
  readonly connectionEnvironment?: S | undefined
  readonly policy?: StudioWritePolicy | undefined
}
export type ConnectionWriteGuardResult =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: S }
export type ConnectionSecretFieldView = ReturnType<typeof readSecretField>
export type ConnectionPropertyRowView = ReturnType<typeof mkPropRow>
export type ConnectionEditorView = ReturnType<typeof readConnectionEditorModel>
export type ConnectionEditableFlags = ConnectionEditorView['editableFlags']
export const CONNECTION_TAB_LABELS: Readonly<Record<ConnectionEditorTabId, S>> = {
  policy: 'Policy',
  oauth: 'OAuth',
  proxy: 'Proxy',
  provider: 'Provider',
}
const SCHEMA = IR.getFamilySchema('connection')
const { readWirePath: rp, schemaFieldPath: fp, buildFieldPatches: bfp, readSchemaField: rf } = IR
const SECRET_KEY_RE =
  /(?:password|passwd|secret|token|api[-_]?key|private[-_]?key|passphrase|credential)/i
const fieldSpec = (id: S): IR.FamilyFieldSpec =>
  SCHEMA.fields.find((f) => f.id === id) as IR.FamilyFieldSpec
const sP = (id: S, raw: Rec): Path => fp(fieldSpec(id), raw)
const isRec = (v: U): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const recs = (v: U): [Rec, N][] =>
  (Array.isArray(v) ? (v as U[]) : []).flatMap((x, i) => (isRec(x) ? [[x, i]] : []))
const rs = (v: U): S => (typeof v === 'string' ? v : '')
const str = (v: U): S => rs(v).trim()
const bl = (v: U): B | undefined => (typeof v === 'boolean' ? v : undefined)
const num = (v: U): N | undefined => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined
}
const at = (r: Rec, p: Path): U => rp(r, p).value
const editAt = (p: Path): B => IR.isWirePathEditable('connection', IR.formatWirePath(p))
const paths = (spec: S): readonly Path[] => spec.split('|').map((item) => item.split('.'))
const parseMap = <K extends S>(spec: S): Readonly<Record<K, readonly Path[]>> =>
  Object.fromEntries(
    spec.split(';').map((entry) => {
      const [k, v = ''] = entry.split('=')
      return [k, paths(v)]
    }),
  ) as Readonly<Record<K, readonly Path[]>>
const canDesc = (r: Rec, p: Path): B =>
  p.slice(1).every((seg, i) => {
    const cur = rp(r, p.slice(0, i + 1))
    return !cur.present || (typeof seg === 'number' ? Array.isArray(cur.value) : isRec(cur.value))
  })
const canIns = (r: Rec, p: Path): B =>
  canDesc(r, p) && (!rp(r, p).present || Array.isArray(at(r, p)))
const resolvePath = (raw: Rec, candidates: readonly Path[]): Path =>
  candidates.find((c) => rp(raw, c).present) ?? candidates[0] ?? []
const PROP_PATHS = paths('provider.properties|properties')
const propertiesPathOf = (raw: Rec): Path => {
  const p = resolvePath(raw, PROP_PATHS)
  return rp(raw, p).present || isRec(raw['provider']) ? p : ['properties']
}
const FIELD_CANDIDATES = parseMap<MappedF>(
  'role=role;owner=owner;user=user|username;timeoutMs=policy.timeoutMs|policy.timeout|timeoutMs|timeout;' +
    'maxRetries=policy.maxRetries|maxRetries|retries;useConnectionSecurity=policy.useConnectionSecurity|useConnectionSecurity;' +
    'securityPolicy=policy.securityPolicy|policy.name|securityPolicy|policyName;oauthEnabled=oauth.enabled|oauthEnabled;' +
    'grantType=oauth.grantType|grantType;tokenUrl=oauth.tokenUrl|tokenUrl;clientId=oauth.clientId|clientId;scope=oauth.scope|scope;' +
    'proxyEnabled=proxy.enabled|useProxy|proxyEnabled;proxyHost=proxy.host|proxy.proxyHost|proxyHost;' +
    'proxyPort=proxy.port|proxy.proxyPort|proxyPort;proxyUser=proxy.user|proxy.proxyUser|proxyUser;' +
    'nonProxyHosts=proxy.nonProxyHosts|nonProxyHosts;providerType=provider.providerType|provider.type|providerType;driverClass=provider.driverClass|driverClass',
)
const SECRET_CANDIDATES = parseMap<ConnectionSecretFieldId>(
  'password=password;apiKey=apiKey;clientSecret=oauth.clientSecret|clientSecret;' +
    'accessToken=oauth.accessToken|accessToken;proxyPassword=proxy.proxyPassword|proxy.password|proxyPassword',
)
const SECRET_FIELDS: ReadonlySet<S> = new Set<S>(Object.keys(SECRET_CANDIDATES))
const SCHEMA_FIELDS: ReadonlySet<S> = new Set(['connectionType', 'environment', 'softCodingKey'])
const hasSecretValue = (v: U): B =>
  isMaskedServerSecret(v) ||
  (typeof v === 'string' ? v.trim() !== '' : isRec(v) && str(v['value']) !== '')

function readSecretField(raw: Rec, id: ConnectionSecretFieldId) {
  const wirePath = resolvePath(raw, SECRET_CANDIDATES[id])
  const entry = rp(raw, wirePath)
  const isMasked = entry.present && hasSecretValue(entry.value)
  const maskedLabel = isMasked ? MASKED_SERVER_SECRET_LABEL : ''
  return { id, wirePath, present: entry.present, isMasked, maskedLabel, displayValue: '' }
}
function mkPropRow(entry: Rec, index: N, rawIndex: N, basePath: Path) {
  const key = str(entry['key']) || str(entry['name'])
  const isMasked =
    isMaskedServerSecret(entry) || (SECRET_KEY_RE.test(key) && hasSecretValue(entry['value']))
  const value = isMasked ? '' : rs(entry['value'])
  const maskedLabel = isMasked ? MASKED_SERVER_SECRET_LABEL : ''
  return {
    index,
    rawIndex,
    wirePath: [...basePath, rawIndex] as Path,
    key,
    value,
    isMasked,
    maskedLabel,
  }
}
const readPropertyRows = (raw: Rec, basePath: Path): readonly ConnectionPropertyRowView[] =>
  recs(at(raw, basePath)).map(([entry, ri], i) => mkPropRow(entry, i, ri, basePath))
function pp(raw: Rec, path: Path, value: U): WP {
  const cur = canDesc(raw, path) ? rp(raw, path) : undefined
  if (!cur) {
    return []
  }
  if (value === undefined) {
    return cur.present ? [{ op: 'clear', path }] : []
  }
  return cur.present && !IR.diffWireTrees(cur.value, value).length
    ? []
    : [{ op: 'set', path, value }]
}
/** Reads a pure, lossless Connections Manager view resolved through FamilySchema. */
export function readConnectionEditorModel(raw: Rec) {
  const [ctPath, epPath] = [sP('connectionType', raw), sP('endpoint', raw)]
  const [envPath, scPath] = [sP('environment', raw), sP('softCodingKey', raw)]
  const f = (id: MappedF): U => at(raw, resolvePath(raw, FIELD_CANDIDATES[id]))
  const sec = (id: ConnectionSecretFieldId) => readSecretField(raw, id)
  const propertiesPath = propertiesPathOf(raw)
  const properties = readPropertyRows(raw, propertiesPath)
  const auth = { password: sec('password'), apiKey: sec('apiKey') }
  const oA = { enabled: bl(f('oauthEnabled')), grantType: str(f('grantType')) }
  const oB = { tokenUrl: rs(f('tokenUrl')), clientId: str(f('clientId')), scope: str(f('scope')) }
  const oauth = { ...oA, ...oB, clientSecret: sec('clientSecret'), accessToken: sec('accessToken') }
  const pA = { enabled: bl(f('proxyEnabled')), host: str(f('proxyHost')) }
  const pB = { port: num(f('proxyPort')), user: str(f('proxyUser')) }
  const proxy = {
    ...pA,
    ...pB,
    nonProxyHosts: rs(f('nonProxyHosts')),
    proxyPassword: sec('proxyPassword'),
  }
  const plA = { timeoutMs: num(f('timeoutMs')), maxRetries: num(f('maxRetries')) }
  const plB = { useConnectionSecurity: bl(f('useConnectionSecurity')) }
  const policy = { ...plA, ...plB, securityPolicy: str(f('securityPolicy')) }
  const ownA = { owner: str(f('owner')), user: str(f('user')) }
  const ownB = { softCodingKey: str(rf(SCHEMA, raw, 'softCodingKey')), softCodingKeyPath: scPath }
  const ownership = { ...ownA, ...ownB }
  const provA = { providerType: str(f('providerType')), driverClass: str(f('driverClass')) }
  const provider = { ...provA, propertiesPath, properties }
  const allS = [
    auth.password,
    auth.apiKey,
    oauth.clientSecret,
    oauth.accessToken,
    proxy.proxyPassword,
  ]
  const maskedSecretCount = [...allS, ...properties].filter((item) => item.isMasked).length
  const eA = { connectionType: editAt(ctPath), endpoint: editAt(epPath) }
  const editableFlags = { ...eA, environment: editAt(envPath), softCodingKey: editAt(scPath) }
  const cA = { connectionType: str(rf(SCHEMA, raw, 'connectionType')), connectionTypePath: ctPath }
  const cB = { endpoint: rs(rf(SCHEMA, raw, 'endpoint')), endpointPath: epPath }
  const cC = { usesUriAlias: epPath[0] === 'uri', environment: str(rf(SCHEMA, raw, 'environment')) }
  const cD = { environmentPath: envPath, role: str(f('role')), ownership, auth, policy, oauth }
  const cE = { proxy, provider, hasMaskedSecrets: maskedSecretCount > 0, maskedSecretCount }
  return { ...cA, ...cB, ...cC, ...cD, ...cE, editableFlags }
}

const patchSchemaField = (raw: Rec, id: S, value: U): WP => {
  const path = sP(id, raw)
  return editAt(path) && canDesc(raw, path) ? bfp(SCHEMA, raw, id, value) : []
}

/** Emits surgical WirePatch[] for non-secret connection fields; never mutates secret fields. */
export function patchConnectionField(raw: Rec, field: ConnectionFieldId, value: U): WP {
  if (SECRET_FIELDS.has(field)) {
    return []
  }
  if (field === 'endpoint' || field === 'uri') {
    return patchSchemaField(raw, 'endpoint', value)
  }
  if (SCHEMA_FIELDS.has(field)) {
    return patchSchemaField(raw, field, value)
  }
  return pp(raw, resolvePath(raw, FIELD_CANDIDATES[field as MappedF]), value)
}

/** Emits surgical WirePatch[] for non-masked Provider property rows; masked rows always emit []. */
export function patchConnectionPropertyRow(
  raw: Rec,
  index: N,
  patch: Readonly<{ key?: S; value?: S }>,
): WP {
  const row = readPropertyRows(raw, propertiesPathOf(raw))[index]
  if (!row || row.isMasked) {
    return []
  }
  const rawRow = at(raw, row.wirePath)
  const keyField = isRec(rawRow) && 'name' in rawRow && !('key' in rawRow) ? 'name' : 'key'
  const kP = patch.key !== undefined ? pp(raw, [...row.wirePath, keyField], patch.key) : []
  const vP =
    patch.value !== undefined && !isMaskedServerSecret(patch.value)
      ? pp(raw, [...row.wirePath, 'value'], patch.value)
      : []
  return [...kP, ...vP]
}

/** Inserts a new non-masked Provider property row into properties[]. */
export function patchConnectionInsertPropertyRow(
  raw: Rec,
  row: Readonly<{ key: S; value: S }>,
  pos?: N,
): WP {
  const path = propertiesPathOf(raw)
  if (isMaskedServerSecret(row.value) || !canIns(raw, path)) {
    return []
  }
  const existing = readPropertyRows(raw, path)
  const rawVal = at(raw, path)
  const total = Array.isArray(rawVal) ? rawVal.length : 0
  const index =
    pos === undefined || !Number.isInteger(pos) || pos >= existing.length
      ? total
      : (existing[Math.max(0, pos)]?.rawIndex ?? total)
  return [{ op: 'insert', path, index, value: { key: row.key, value: row.value } }]
}

/** Deletes a non-masked Provider property row; masked rows are protected and emit []. */
export function patchConnectionDeletePropertyRow(raw: Rec, index: N): WP {
  const path = propertiesPathOf(raw)
  const row = readPropertyRows(raw, path)[index]
  return row && !row.isMasked ? [{ op: 'delete', path, index: row.rawIndex }] : []
}

/** Replaces a secret value only when explicitReplace is true and nextValue is non-blank and non-masked. */
export function patchConnectionSecretReplacement(
  raw: Rec,
  input: ConnectionSecretReplacementInput,
): WP {
  const ok =
    input.explicitReplace === true &&
    typeof input.nextValue === 'string' &&
    input.nextValue.trim() !== '' &&
    !isMaskedServerSecret(input.nextValue)
  if (!ok) {
    return []
  }
  const { target } = input
  switch (target.kind) {
    case 'field': {
      const basePath = resolvePath(raw, SECRET_CANDIDATES[target.field])
      const cur = rp(raw, basePath)
      const writePath =
        cur.present && isRec(cur.value) && 'value' in cur.value ? [...basePath, 'value'] : basePath
      return pp(raw, writePath, input.nextValue)
    }
    case 'property': {
      const row = readPropertyRows(raw, propertiesPathOf(raw))[target.index]
      return row ? pp(raw, [...row.wirePath, 'value'], input.nextValue) : []
    }
    default:
      return assertNever(target)
  }
}

/** Fail-closed write guard for Connections Manager edits and saves. */
export function evaluateConnectionWriteGuard(
  input: ConnectionWriteGuardInput,
): ConnectionWriteGuardResult {
  const [env, targetEnv] = [input.environment.trim(), input.connectionEnvironment?.trim() ?? '']
  const allow = (value: S) => isWriteAllowedEnvironment(value, input.policy)
  const denied = (
    [
      [
        input.readOnly !== false,
        'Connections are read-only in this session. Switch to an editable development session to make changes.',
      ],
      [!env, 'Confirm the JD Edwards environment before saving connection changes.'],
      [
        !allow(env),
        `Saving connections is blocked in ${env}. Switch to a development or sandbox environment to edit connections.`,
      ],
      [
        input.canWriteInEnvironment !== true,
        `This session cannot save connections in ${env}. Check your environment write access and try again.`,
      ],
      [
        Boolean(targetEnv) && !allow(targetEnv),
        `Saving a connection targeting ${targetEnv} is blocked. Switch to a development or sandbox target.`,
      ],
    ] as const
  ).find(([failed]) => failed)
  return denied ? { allowed: false, reason: denied[1] } : { allowed: true }
}
