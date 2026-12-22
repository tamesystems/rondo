import { css, type Handle, type RemixNode as RN } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import * as P from './component-editor-primitives.tsx'
import * as M from './connection-editor-model.ts'
import { extractKeptAsSavedEntries, type KeptAsSavedEntry, type WirePatch } from './graph-ir.ts'
import type { StudioWritePolicy } from './studio-write-client.ts'

type S = string
type N = number
type B = boolean
type Rec = Readonly<Record<S, unknown>>
type TabId = M.ConnectionEditorTabId
type FieldId = M.ConnectionEditableFieldId
type PendingSecret = { readonly target: M.ConnectionSecretTarget; readonly label: S }
type Emit = (patches: readonly WirePatch[]) => void

export interface ConnectionEditorProps {
  readonly rawSnapshot: Rec
  readonly environment: S
  readonly canWriteInEnvironment: B
  readonly readOnly: B
  readonly policy?: StudioWritePolicy | undefined
  readonly canReserve?: B | undefined
  readonly onReserve?: (() => void) | undefined
  readonly compactSelect?: B | undefined
  readonly onPatchWire: Emit
}

const mkSt = (rr: () => void) => ({
  tab: 'policy' as TabId,
  openProp: undefined as N | undefined,
  pending: undefined as PendingSecret | undefined,
  draft: '',
  draftErr: undefined as S | undefined,
  upd: (fn: () => void) => (fn(), rr()),
})
type State = ReturnType<typeof mkSt>
type Ctx = { raw: Rec; v: M.ConnectionEditorView; locked: B; emit: Emit; st: State }

const { Banner, Button: Btn, color: C, ModalDialog, plural, requestRender } = UI
const { segmentedPanelId, segmentedTabId, StatusBadge, SwitchField: Sw, TextField: Tf } = UI
const { typeScale: T } = UI
const TABS: readonly TabId[] = ['policy', 'oauth', 'proxy', 'provider']
const TAB_HINTS: Readonly<Record<TabId, S>> = {
  policy: 'Timeouts, retries, and connection security credentials',
  oauth: 'Token endpoint, client credentials, and OAuth scopes',
  proxy: 'Outbound proxy host, port, credentials, and exclusions',
  provider: 'Provider driver settings and custom connection properties',
}
const BLK_HEAD = 'Connection editing is blocked'
const MASKED_HINT = 'Stored on the server and kept untouched unless replaced'
const EMPTY_SEC_HINT = 'No secret stored on the server yet'
const MODAL_COPY = 'Enter a new secret value. Cancel to keep the current server secret untouched.'
const ERR_MASKED = 'Enter a non-masked secret value before saving'
const REJECT_HINT = 'Masked placeholders and blank values are rejected'
const ws = (s: S) => new Set(s.split(' '))
const OWNED_ROOT = ws(
  'role owner user username timeoutMs timeout maxRetries retries useConnectionSecurity securityPolicy policyName oauthEnabled grantType tokenUrl clientId scope useProxy proxyEnabled proxyHost proxyPort proxyUser nonProxyHosts providerType driverClass properties password apiKey clientSecret accessToken proxyPassword',
)
const OWNED_SUB: Readonly<Record<S, ReadonlySet<S>>> = {
  policy: ws('timeoutMs timeout maxRetries retries useConnectionSecurity securityPolicy name'),
  oauth: ws('enabled grantType tokenUrl clientId scope clientSecret accessToken'),
  proxy: ws(
    'enabled host proxyHost port proxyPort user proxyUser nonProxyHosts proxyPassword password',
  ),
  provider: ws('providerType type driverClass properties'),
}
const SECRET_RE =
  /(?:password|passwd|secret|token|api[-_]?key|private[-_]?key|passphrase|credential)/i

const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const noop = () => undefined
const box = (mix: ReturnType<typeof css>, ...xs: RN[]) => <div mix={mix}>{xs}</div>
const col = (...xs: RN[]) => box(col12Css, ...xs)
const grid = (...xs: RN[]) => box(gridCss, ...xs)
const smBtn = (variant: UI.ButtonVariant, text: S, onPress: () => void, disabled = false) => (
  <Btn {...{ variant, size: 'sm' as const, disabled, onPress }}>{text}</Btn>
)
const shiftOpen = (cur: N | undefined, rm: N): N | undefined =>
  cur === undefined || cur === rm ? undefined : cur - Number(cur > rm)
const safeKept = (k: S, val: unknown): unknown =>
  M.isMaskedServerSecret(val) || (SECRET_RE.test(k) && val !== undefined && val !== '')
    ? M.MASKED_SERVER_SECRET_LABEL
    : val

function keptEntriesOf(raw: Rec): readonly KeptAsSavedEntry[] {
  const out: KeptAsSavedEntry[] = []
  for (const e of extractKeptAsSavedEntries('connection', raw)) {
    const sub = e.reason === 'unmodeled' ? OWNED_SUB[e.path] : undefined
    if (sub && isRec(e.value)) {
      for (const [k, val] of Object.entries(e.value)) {
        if (!sub.has(k)) {
          out.push({ path: `${e.path}.${k}`, key: k, value: safeKept(k, val), reason: 'unmodeled' })
        }
      }
    } else if (e.reason !== 'unmodeled' || !OWNED_ROOT.has(e.path)) {
      out.push({ ...e, value: safeKept(e.key, e.value) })
    }
  }
  return out
}

const setF = (c: Ctx, f: FieldId, v: unknown) => c.emit(M.patchConnectionField(c.raw, f, v))
const tf = (c: Ctx, f: FieldId, label: S, value: S, ed = true): RN => {
  const p = { id: `cm-${f}`, label, value, disabled: c.locked || !ed }
  return <Tf key={f} {...p} onChange={(s) => setF(c, f, s)} />
}
const nf = (c: Ctx, f: FieldId, label: S, value: N | undefined, min: N): RN => {
  const onChange = (s: S) => {
    const n = s.trim() === '' ? undefined : Number(s.trim())
    if (n === undefined || (Number.isFinite(n) && n >= min)) {
      setF(c, f, n)
    }
  }
  const p = { id: `cm-${f}`, label, type: 'number' as const, min, disabled: c.locked }
  return <Tf key={f} {...p} value={value === undefined ? '' : String(value)} onChange={onChange} />
}
const sw = (c: Ctx, f: FieldId, label: S, checked: B | undefined): RN => {
  const p = { id: `cm-${f}`, label, checked: checked === true, disabled: c.locked }
  return <Sw key={f} {...p} onChange={(b) => setF(c, f, b)} />
}
const openModal = (st: State, target: M.ConnectionSecretTarget, label: S) =>
  st.upd(() => Object.assign(st, { pending: { target, label }, draft: '', draftErr: undefined }))

function secretControl(
  c: Ctx,
  id: S,
  label: S,
  masked: B,
  target: M.ConnectionSecretTarget,
  modalLabel = label,
): RN {
  const onP = () => (c.locked ? undefined : openModal(c.st, target, modalLabel))
  const btn = smBtn('secondary', masked ? 'Replace secret' : 'Set secret', onP, c.locked)
  const val = masked ? M.MASKED_SERVER_SECRET_LABEL : ''
  const hint = masked ? MASKED_HINT : EMPTY_SEC_HINT
  const field = <Tf {...{ id, label, value: val, disabled: true, hint, onChange: noop }} />
  const k = target.kind === 'field' ? 'data-secret-field' : 'data-secret-property'
  const dVal = target.kind === 'field' ? target.field : target.index
  return (
    <div key={id} {...{ [k]: dVal }} mix={col4Css}>
      {[field, <div>{btn}</div>]}
    </div>
  )
}
const secSlot = (c: Ctx, s: M.ConnectionSecretFieldView, label: S) =>
  secretControl(c, `cm-${s.id}`, label, s.isMasked, { kind: 'field', field: s.id })

function renderTargetBand(c: Ctx): RN {
  const { v } = c
  const ef = v.editableFlags
  const children = [
    tf(c, 'connectionType', 'Connection type', v.connectionType, ef.connectionType),
    tf(c, 'endpoint', 'Endpoint', v.endpoint, ef.endpoint),
    tf(c, 'environment', 'Environment', v.environment, ef.environment),
    tf(c, 'role', 'Role', v.role),
    tf(c, 'owner', 'Owner', v.ownership.owner),
    tf(c, 'user', 'User', v.ownership.user),
    tf(c, 'softCodingKey', 'Soft coding key', v.ownership.softCodingKey, ef.softCodingKey),
  ]
  return P.renderEditorTargetBand({ ariaLabel: 'Connection target', children })
}

function renderProviderTab(c: Ctx): RN {
  const { raw, v, locked, emit, st } = c
  const rows = v.provider.properties
  const setOpen = (i: N | undefined) => st.upd(() => (st.openProp = i))
  const onAdd = () => {
    setOpen(rows.length)
    emit(M.patchConnectionInsertPropertyRow(raw, { key: '', value: '' }))
  }
  const onRemove = (i: N) => {
    const patches = M.patchConnectionDeletePropertyRow(raw, i)
    if (patches.length > 0) {
      setOpen(shiftOpen(st.openProp, i))
      emit(patches)
    }
  }
  const renderSummary = (r: M.ConnectionPropertyRowView) => {
    const badge = <StatusBadge tone="neutral" icon="lock" label={M.MASKED_SERVER_SECRET_LABEL} />
    const plain = r.value ? <span mix={subCss}>{r.value}</span> : null
    return (
      <span mix={rowCss}>
        {[<span>{r.key || 'Unnamed property'}</span>, r.isMasked ? badge : plain]}
      </span>
    )
  }
  const renderEditor = (r: M.ConnectionPropertyRowView, i: N) => {
    if (r.isMasked) {
      const kP = { id: `cm-pk-${i}`, label: 'Key', value: r.key, disabled: true, onChange: noop }
      const t = { kind: 'property' as const, index: i }
      const vEl = secretControl(c, `cm-pv-${i}`, 'Value', true, t, r.key || `property ${i + 1}`)
      return [<Tf key="k" {...kP} hint="Protected server secret property" />, vEl]
    }
    const onK = (key: S) => emit(M.patchConnectionPropertyRow(raw, i, { key }))
    const onV = (value: S) => emit(M.patchConnectionPropertyRow(raw, i, { value }))
    const kP = { id: `cm-pk-${i}`, label: 'Key', value: r.key, disabled: locked, onChange: onK }
    const vP = { id: `cm-pv-${i}`, label: 'Value', value: r.value, disabled: locked, onChange: onV }
    return [<Tf key="k" {...kP} />, <Tf key="v" {...vP} />]
  }
  const head = grid(
    tf(c, 'providerType', 'Provider type', v.provider.providerType),
    tf(c, 'driverClass', 'Driver class', v.provider.driverClass),
  )
  const p1 = { id: 'cm-props', rows, renderSummary, renderEditor, expandedIndex: st.openProp }
  const p2 = { onExpandedChange: setOpen, emptyText: 'No provider properties yet', onAdd, onRemove }
  const p3 = { addLabel: 'Add property', removeLabel: 'Remove property', readOnly: locked }
  return col(
    head,
    box(col4Css, <span mix={secCss}>Properties</span>, P.renderRowList({ ...p1, ...p2, ...p3 })),
  )
}

function renderTabBody(c: Ctx): RN {
  const { policy: pl, auth, oauth: oa, proxy: px } = c.v
  if (c.st.tab === 'policy') {
    const f1 = [
      nf(c, 'timeoutMs', 'Timeout (ms)', pl.timeoutMs, 0),
      nf(c, 'maxRetries', 'Max retries', pl.maxRetries, 0),
      tf(c, 'securityPolicy', 'Security policy', pl.securityPolicy),
    ]
    const f2 = [secSlot(c, auth.password, 'Password'), secSlot(c, auth.apiKey, 'API key')]
    const s1 = sw(c, 'useConnectionSecurity', 'Use connection security', pl.useConnectionSecurity)
    return col(grid(...f1), s1, grid(...f2))
  }
  if (c.st.tab === 'oauth') {
    const f1 = [
      tf(c, 'grantType', 'Grant type', oa.grantType),
      tf(c, 'tokenUrl', 'Token URL', oa.tokenUrl),
      tf(c, 'clientId', 'Client ID', oa.clientId),
      tf(c, 'scope', 'Scope', oa.scope),
    ]
    const f2 = [
      secSlot(c, oa.clientSecret, 'Client secret'),
      secSlot(c, oa.accessToken, 'Access token'),
    ]
    return col(sw(c, 'oauthEnabled', 'Enable OAuth', oa.enabled), grid(...f1), grid(...f2))
  }
  if (c.st.tab === 'proxy') {
    const f1 = [
      tf(c, 'proxyHost', 'Proxy host', px.host),
      nf(c, 'proxyPort', 'Proxy port', px.port, 1),
      tf(c, 'proxyUser', 'Proxy user', px.user),
      tf(c, 'nonProxyHosts', 'Non-proxy hosts', px.nonProxyHosts),
    ]
    const s1 = sw(c, 'proxyEnabled', 'Use proxy', px.enabled)
    return col(s1, grid(...f1), grid(secSlot(c, px.proxyPassword, 'Proxy password')))
  }
  return renderProviderTab(c)
}

function renderReplaceModal(c: Ctx): RN {
  const { pending, draft, draftErr } = c.st
  if (!pending || c.locked) {
    return null
  }
  const close = () =>
    c.st.upd(() => Object.assign(c.st, { pending: undefined, draft: '', draftErr: undefined }))
  const confirm = () => {
    const req = { target: pending.target, nextValue: draft, explicitReplace: true }
    const patches = M.patchConnectionSecretReplacement(c.raw, req)
    if (patches.length === 0) {
      c.st.upd(() => (c.st.draftErr = ERR_MASKED))
      return
    }
    c.emit(patches)
    close()
  }
  const footer = [smBtn('secondary', 'Cancel', close), smBtn('primary', 'Save new secret', confirm)]
  const onD = (d: S) => c.st.upd(() => Object.assign(c.st, { draft: d, draftErr: undefined }))
  const tf1 = { id: 'cm-secret-replace', type: 'password' as const, hint: REJECT_HINT }
  const tf2 = { label: `New ${pending.label.toLowerCase()}`, value: draft, error: draftErr }
  return (
    <ModalDialog title={`Replace ${pending.label}?`} onCancel={close} footer={footer}>
      <p mix={copyCss}>{MODAL_COPY}</p>
      <Tf {...tf1} {...tf2} onChange={onD} />
    </ModalDialog>
  )
}

/** 5-band Redwood Connections Manager editor built on FamilySchema and fail-closed write guards. */
export function ConnectionEditor(handle: Handle<ConnectionEditorProps>) {
  const st = mkSt(() => requestRender(handle))
  return () => {
    const p = handle.props
    const [raw, v] = [p.rawSnapshot, M.readConnectionEditorModel(p.rawSnapshot)]
    const gA = { environment: p.environment, canWriteInEnvironment: p.canWriteInEnvironment }
    const gB = { connectionEnvironment: v.environment, policy: p.policy }
    const evalG = (ro: B) => M.evaluateConnectionWriteGuard({ ...gA, ...gB, readOnly: ro })
    const [guard, envGuard] = [evalG(p.readOnly), p.readOnly ? evalG(false) : evalG(p.readOnly)]
    const locked = !guard.allowed || p.readOnly
    st.pending = locked ? undefined : st.pending
    const emit: Emit = (xs) => (!locked && xs.length > 0 ? p.onPatchWire(xs) : undefined)
    const c: Ctx = { raw, v, locked, emit, st }
    const gBan = envGuard.allowed ? null : (
      <Banner key="g" tone="warning" headline={BLK_HEAD} guidance={envGuard.reason} />
    )
    const roP = { editable: !p.readOnly, canReserve: p.canReserve, onReserve: p.onReserve }
    const propCount = v.provider.properties.length
    const options: readonly P.EditorModeOption<TabId>[] = TABS.map((id) => ({
      value: id,
      label: M.CONNECTION_TAB_LABELS[id],
      hint: TAB_HINTS[id],
      badge: id === 'provider' && propCount > 0 ? propCount : undefined,
    }))
    const secLabel = `${plural(v.maskedSecretCount, 'server secret')} hidden`
    const trailing = v.hasMaskedSecrets ? (
      <StatusBadge tone="neutral" icon="lock" label={secLabel} />
    ) : undefined
    const mA = { id: 'cm-tabs', idPrefix: 'cm', role: 'tablist' as const, fullWidth: true }
    const mB = { ariaLabel: 'Connection sections', compactSelect: p.compactSelect, options }
    const mC = { activeValue: st.tab, trailing, onChange: (n: TabId) => st.upd(() => (st.tab = n)) }
    const modeBar = P.renderEditorModeBar<TabId>({ ...mA, ...mB, ...mC })
    const wp = { role: 'tabpanel' as const, id: segmentedPanelId('cm', st.tab) }
    const work = (
      <div {...wp} aria-labelledby={segmentedTabId('cm', st.tab)} mix={col12Css}>
        {renderTabBody(c)}
      </div>
    )
    const notices = [gBan, P.renderEditorReadOnlyBanner(roP)]
    const s1 = { notices, target: renderTargetBand(c), modeBar, work }
    const s2 = { keptEntries: keptEntriesOf(raw), modal: renderReplaceModal(c) }
    return P.renderComponentEditorSurface({ ...s1, ...s2 })
  }
}

const g1 = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 } as const
const cols = 'repeat(auto-fit, minmax(180px, 1fr))'
const [col4Css, col12Css] = [css({ ...g1, gap: '4px' }), css({ ...g1, gap: '12px' })]
const gridCss = css({ ...g1, gridTemplateColumns: cols, alignItems: 'start', gap: '8px' })
const rowCss = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' })
const secCss = css({ fontSize: T.sm, fontWeight: 600, color: C.text })
const subCss = css({ fontSize: T.xs, color: C.textSecondary })
const copyCss = css({ margin: 0, fontSize: T.sm, color: C.text, lineHeight: 1.45 })
