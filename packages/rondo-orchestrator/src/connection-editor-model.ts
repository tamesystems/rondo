import { assertNever, isSensitiveFieldKey } from '@tamesystems/rondo-host'

import * as IR from './graph-ir.ts'
import { resolveStudioWriteAuthority } from './lifecycle-permissions.ts'
import { isWriteAllowedEnvironment, type StudioWritePolicy } from './studio-write-client.ts'

export const { isMaskedServerSecret, MASKED_SERVER_SECRET_LABEL } = IR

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
export type ConnectionPropertySecretTarget = {
  readonly kind: 'property'
  readonly rowKey: S
  readonly maskedDigest: S
}
export type ConnectionSecretTarget =
  | { readonly kind: 'field'; readonly field: ConnectionSecretFieldId }
  | ConnectionPropertySecretTarget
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
const canDesc = (r: Rec, p: Path): B =>
  p.slice(1).every((seg, i) => {
    const cur = rp(r, p.slice(0, i + 1))
    return !cur.present || (typeof seg === 'number' ? Array.isArray(cur.value) : isRec(cur.value))
  })
const canIns = (r: Rec, p: Path): B =>
  canDesc(r, p) && (!rp(r, p).present || Array.isArray(at(r, p)))
const propertiesPathOf = (raw: Rec): Path => {
  const p = sP('properties', raw)
  return rp(raw, p).present || isRec(raw['provider']) ? p : ['properties']
}
const SECRET_FIELDS: ReadonlySet<S> = new Set<S>([
  'password',
  'apiKey',
  'clientSecret',
  'accessToken',
  'proxyPassword',
])
const SCHEMA_FIELDS: ReadonlySet<S> = new Set(['connectionType', 'environment', 'softCodingKey'])
const hasSecretValue = (v: U): B =>
  isMaskedServerSecret(v) ||
  (typeof v === 'string' ? v.trim() !== '' : isRec(v) && str(v['value']) !== '')

function readSecretField(raw: Rec, id: ConnectionSecretFieldId) {
  const wirePath = sP(id, raw)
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
  const maskedDigest = isMasked ? IR.computeSourceFingerprint(entry) : undefined
  return {
    index,
    rawIndex,
    wirePath: [...basePath, rawIndex] as Path,
    key,
    value,
    isMasked,
    maskedLabel,
    maskedDigest,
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
  const f = (id: MappedF): U => at(raw, sP(id, raw))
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
  const path = sP(field, raw)
  return editAt(path) ? pp(raw, path, value) : []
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

export interface ConnectionSecretReplacement {
  readonly target: ConnectionSecretTarget
  readonly nextValue: S
}

/** Builds the stable identity target for a masked provider property row. */
export function propertySecretTarget(
  row: Pick<ConnectionPropertyRowView, 'key' | 'isMasked' | 'maskedDigest'>,
): ConnectionPropertySecretTarget | undefined {
  return row.isMasked && row.maskedDigest !== undefined
    ? { kind: 'property', rowKey: row.key, maskedDigest: row.maskedDigest }
    : undefined
}

export function connectionSecretKey(target: ConnectionSecretTarget): S {
  return target.kind === 'field'
    ? `field:${target.field}`
    : `property:${JSON.stringify([target.rowKey, target.maskedDigest])}`
}

type SecretTargetResolution =
  | { readonly ok: true; readonly wirePath: Path }
  | { readonly ok: false; readonly reason: S }

function resolveSecretTargetPath(raw: Rec, target: ConnectionSecretTarget): SecretTargetResolution {
  switch (target.kind) {
    case 'field': {
      const basePath = sP(target.field, raw)
      const cur = rp(raw, basePath)
      const wirePath: Path =
        cur.present && isRec(cur.value) && 'value' in cur.value ? [...basePath, 'value'] : basePath
      return canDesc(raw, wirePath)
        ? { ok: true, wirePath }
        : {
            ok: false,
            reason: `Connection secret field "${target.field}" path "${IR.formatWirePath(wirePath)}" cannot be verified. Reload the connection before saving.`,
          }
    }
    case 'property': {
      const rows = readPropertyRows(raw, propertiesPathOf(raw))
      const matches = rows.filter(
        (row) =>
          row.isMasked && row.key === target.rowKey && row.maskedDigest === target.maskedDigest,
      )
      const [match, extra] = matches
      if (!match) {
        const state = rows.some((row) => row.key === target.rowKey)
          ? 'changed unexpectedly'
          : 'is missing from the draft'
        return {
          ok: false,
          reason: `Connection secret property "${target.rowKey}" ${state} and cannot be verified. Reload the connection before saving.`,
        }
      }
      if (extra) {
        return {
          ok: false,
          reason: `Connection secret property "${target.rowKey}" is ambiguous (${matches.length} matching rows) and cannot be verified. Reload the connection before saving.`,
        }
      }
      const wirePath: Path = [...match.wirePath, 'value']
      return canDesc(raw, wirePath)
        ? { ok: true, wirePath }
        : {
            ok: false,
            reason: `Connection secret property "${target.rowKey}" cannot be verified at its current path. Reload the connection before saving.`,
          }
    }
    default:
      return assertNever(target)
  }
}

/** Returns true when a secret target uniquely resolves to a writable path in the snapshot. */
export function isConnectionSecretTargetValid(raw: Rec, target: ConnectionSecretTarget): B {
  return resolveSecretTargetPath(raw, target).ok
}

/** Retains only staged secret replacements whose targets uniquely resolve in the current snapshot. */
export function retainValidConnectionSecrets(
  raw: Rec,
  pending: readonly ConnectionSecretReplacement[],
): readonly ConnectionSecretReplacement[] {
  return pending.filter((item) => resolveSecretTargetPath(raw, item.target).ok)
}

const isValidReplacementValue = (v: S): B =>
  typeof v === 'string' && v.trim() !== '' && !isMaskedServerSecret(v)

/**
 * Stages an in-memory secret replacement without emitting any WirePatch, so plaintext
 * credentials never enter undo stacks, localStorage drafts, or Git review bundles.
 */
export function createConnectionSecretReplacement(
  raw: Rec,
  input: ConnectionSecretReplacementInput,
): ConnectionSecretReplacement | undefined {
  if (input.explicitReplace !== true || !isValidReplacementValue(input.nextValue)) {
    return undefined
  }
  return resolveSecretTargetPath(raw, input.target).ok
    ? { target: input.target, nextValue: input.nextValue }
    : undefined
}

function maskedSecretFieldsOf(raw: Rec): readonly ConnectionSecretFieldView[] {
  const v = readConnectionEditorModel(raw)
  return [
    v.auth.password,
    v.auth.apiKey,
    v.oauth.clientSecret,
    v.oauth.accessToken,
    v.proxy.proxyPassword,
  ].filter((x) => x.isMasked)
}

function maskedPropertyRowsOf(raw: Rec): readonly ConnectionPropertyRowView[] {
  return readPropertyRows(raw, propertiesPathOf(raw)).filter((row) => row.isMasked)
}

function groupMaskedPropertyEntries(
  raw: Rec,
): ReadonlyMap<S, { readonly rowKey: S; readonly entries: readonly U[] }> {
  const groups = new Map<S, { readonly rowKey: S; entries: U[] }>()
  for (const row of maskedPropertyRowsOf(raw)) {
    const target = propertySecretTarget(row)
    if (!target) {
      continue
    }
    const key = connectionSecretKey(target)
    const entry = at(raw, row.wirePath)
    const existing = groups.get(key)
    if (existing) {
      existing.entries.push(entry)
    } else {
      groups.set(key, { rowKey: row.key, entries: [entry] })
    }
  }
  return groups
}

/** Returns true when a wire path targets a read-only connection secret field or masked property row. */
export function isConnectionSecretWirePath(raw: Rec, path: Path): B {
  const dot = IR.formatWirePath(path)
  if (!editAt(path)) {
    return true
  }
  return maskedPropertyRowsOf(raw).some((row) => {
    const base = IR.formatWirePath(row.wirePath)
    return dot === base || dot.startsWith(`${base}.`) || dot.startsWith(`${base}[`)
  })
}

/** Returns true when any server-masked secret on the connection has not been replaced in memory. */
export function hasUnreplacedMaskedSecrets(
  raw: Rec,
  pending: readonly ConnectionSecretReplacement[] = [],
): B {
  const replaced = new Set(
    retainValidConnectionSecrets(raw, pending).map((item) => connectionSecretKey(item.target)),
  )
  const unreplacedField = maskedSecretFieldsOf(raw).some(
    (field) => !replaced.has(connectionSecretKey({ kind: 'field', field: field.id })),
  )
  if (unreplacedField) {
    return true
  }
  return maskedPropertyRowsOf(raw).some((row) => {
    const target = propertySecretTarget(row)
    return !target || !replaced.has(connectionSecretKey(target))
  })
}

function resolvePendingSecretPatches(
  draftSnapshot: Rec,
  pending: readonly ConnectionSecretReplacement[],
): { readonly patches: readonly IR.WirePatch[]; readonly replacedFields: ReadonlySet<S> } {
  const patches: IR.WirePatch[] = []
  const replacedFields = new Set<S>()
  for (const item of pending) {
    if (!isValidReplacementValue(item.nextValue)) {
      throw new Error(
        'Connection secret replacement contains an empty or masked value and cannot be applied.',
      )
    }
    const resolved = resolveSecretTargetPath(draftSnapshot, item.target)
    if (!resolved.ok) {
      throw new Error(resolved.reason)
    }
    if (item.target.kind === 'field') {
      replacedFields.add(item.target.field)
    }
    patches.push({ op: 'set', path: resolved.wirePath, value: item.nextValue })
  }
  return { patches, replacedFields }
}

function assertUntouchedMaskedFieldsIntact(
  serverSnapshot: Rec,
  draftSnapshot: Rec,
  replacedFields: ReadonlySet<S>,
): void {
  for (const field of maskedSecretFieldsOf(serverSnapshot)) {
    if (replacedFields.has(field.id)) {
      continue
    }
    const [exp, act] = [rp(serverSnapshot, field.wirePath), rp(draftSnapshot, field.wirePath)]
    if (exp.present !== act.present || IR.diffWireTrees(exp.value, act.value).length > 0) {
      throw new Error(
        `Connection secret path "${IR.formatWirePath(field.wirePath)}" changed unexpectedly. Reload the connection before saving.`,
      )
    }
  }
}

function assertServerMaskedPropertiesIntact(serverSnapshot: Rec, draftSnapshot: Rec): void {
  const draftPropGroups = groupMaskedPropertyEntries(draftSnapshot)
  for (const [key, srvGroup] of groupMaskedPropertyEntries(serverSnapshot)) {
    const draftEntries = draftPropGroups.get(key)?.entries ?? []
    const matching = draftEntries.filter((draftEntry) =>
      srvGroup.entries.some((srvEntry) => IR.diffWireTrees(srvEntry, draftEntry).length === 0),
    )
    if (matching.length < srvGroup.entries.length) {
      throw new Error(
        `Connection secret property "${srvGroup.rowKey}" changed unexpectedly or was removed. Reload the connection before saving.`,
      )
    }
    if (matching.length > srvGroup.entries.length) {
      throw new Error(
        `Connection secret property "${srvGroup.rowKey}" is ambiguous (${matching.length} matching rows). Reload the connection before saving.`,
      )
    }
  }
}

/** Verifies untouched masked secrets still match the server snapshot and applies ephemeral secret replacements. */
export function applyConnectionSecretOverridesForSubmit(input: {
  readonly serverSnapshot: Rec
  readonly draftSnapshot: Rec
  readonly pendingSecrets?: readonly ConnectionSecretReplacement[] | undefined
}): Rec {
  const { patches, replacedFields } = resolvePendingSecretPatches(
    input.draftSnapshot,
    input.pendingSecrets ?? [],
  )
  assertUntouchedMaskedFieldsIntact(input.serverSnapshot, input.draftSnapshot, replacedFields)
  assertServerMaskedPropertiesIntact(input.serverSnapshot, input.draftSnapshot)
  return IR.applyWirePatches(input.draftSnapshot, patches)
}

/** Refuses Save As or Git review bundle export when masked or pending plaintext secrets exist. */
export function assertConnectionExportAllowed(
  raw: Rec,
  pendingSecrets: readonly ConnectionSecretReplacement[] = [],
): void {
  if (pendingSecrets.length > 0) {
    throw new Error(
      'Save or discard pending connection secret replacements before copying or exporting.',
    )
  }
  if (readConnectionEditorModel(raw).hasMaskedSecrets) {
    throw new Error(
      'Connections with server-masked secrets cannot be copied with Save As or exported to Git.',
    )
  }
}

function isExportBlockingSecretEntry(key: string, entry: unknown, sensitivePair: boolean): boolean {
  if (typeof entry !== 'string') {
    return false
  }
  if (isMaskedServerSecret(entry)) {
    return true
  }
  return (isSensitiveFieldKey(key) || (sensitivePair && key === 'value')) && entry.trim() !== ''
}

function recordHasExportBlockingSecrets(
  rec: Record<string, unknown>,
  seen: Set<object>,
  depth: number,
): boolean {
  const nameField = rec['name']
  const sensitivePair = typeof nameField === 'string' && isSensitiveFieldKey(nameField)
  for (const [key, entry] of Object.entries(rec)) {
    if (isExportBlockingSecretEntry(key, entry, sensitivePair)) {
      return true
    }
    if (snapshotHasExportBlockingSecrets(entry, seen, depth + 1)) {
      return true
    }
  }
  return false
}

function snapshotHasExportBlockingSecrets(
  value: unknown,
  seen: Set<object> = new Set(),
  depth = 0,
): boolean {
  if (depth > 24 || value === null || typeof value !== 'object' || seen.has(value)) {
    return false
  }
  seen.add(value)
  if (Array.isArray(value)) {
    return value.some((item) => snapshotHasExportBlockingSecrets(item, seen, depth + 1))
  }
  return recordHasExportBlockingSecrets(value as Record<string, unknown>, seen, depth)
}

/** Refuses Save As or Git review bundle export when masked or plaintext secrets exist in any component family. */
export function assertComponentExportAllowed(
  family: S,
  raw: Rec,
  pendingSecrets: readonly ConnectionSecretReplacement[] = [],
): void {
  if (family === 'connection') {
    assertConnectionExportAllowed(raw, pendingSecrets)
    return
  }
  if (snapshotHasExportBlockingSecrets(raw)) {
    throw new Error(
      'Components containing masked or plaintext secrets cannot be copied with Save As or exported to Git.',
    )
  }
}

/** Fail-closed write guard for Connections Manager edits and saves. */
export function evaluateConnectionWriteGuard(
  input: ConnectionWriteGuardInput,
): ConnectionWriteGuardResult {
  const [env, targetEnv] = [input.environment.trim(), input.connectionEnvironment?.trim() ?? '']
  const allow = (value: S) => isWriteAllowedEnvironment(value, input.policy)
  const auth = resolveStudioWriteAuthority({
    environment: env,
    canWriteInEnvironment: input.canWriteInEnvironment,
    targetEnvironment: targetEnv || undefined,
    policy: input.policy,
  })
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
      [!auth.allowed, auth.reason ?? 'Connection writes are blocked in this environment.'],
    ] as const
  ).find(([failed]) => failed)
  return denied ? { allowed: false, reason: denied[1] } : { allowed: true }
}
