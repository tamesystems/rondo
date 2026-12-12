import { css, type Handle, type RemixNode } from 'remix/component'

import {
  createIgnitionGatewayClient,
  type EnterpriseUser,
  type IgnitionGatewayEnterpriseOne,
} from '@tamesystems/rondo-host'
import {
  parseStackSpec,
  StackRenderer,
  type ActivityLogEntry,
  type StackRuntimeEnv,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  color,
  darkThemeScope,
  ModalDialog,
  requestRender,
  SelectField,
  StateScreen,
  TextField,
} from '@tamesystems/rondo-ui'

import {
  createIgnitionRuntimeEnv,
  createPerspectiveTagBridge,
  type PerspectiveTagBridge,
  type PerspectiveTagInputMap,
} from './runtime-env.ts'

export type IgnitionComponentEventName =
  | 'onMutationSuccess'
  | 'onMutationFailure'
  | 'onMutationUnconfirmed'
  | 'onCardChanged'

export type IgnitionEventEmitter = (
  eventName: IgnitionComponentEventName,
  payload: Readonly<Record<string, unknown>>,
) => void

export interface E1StackPlayerProps {
  /** `'baked'` pins a validated StackSpec JSON; `'catalog'` lets operators choose from Mode A specs. */
  readonly mode?: 'baked' | 'catalog' | undefined
  readonly stackId?: string | undefined
  readonly bakedSpec?: StackSpec | string | undefined
  readonly catalogSpecs?: readonly StackSpec[] | undefined
  readonly viewport?: 'desktop' | 'handheld' | 'hmi' | undefined
  /** Perspective `session.props.theme` (e.g. `'light'`, `'dark'`, `'dark-cool'`). */
  readonly theme?: string | undefined
  readonly connectionProfile?: string | undefined
  readonly stationKey?: string | undefined
  readonly basePath?: string | undefined
  readonly csrfToken?: string | (() => string | undefined) | undefined
  readonly user?: EnterpriseUser | undefined
  readonly roles?: readonly string[] | undefined
  readonly gatewayConnected?: boolean | undefined
  /** Live Perspective tag bindings mapped by logical key declared in `StackSpec.tags`. */
  readonly tagInputs?: PerspectiveTagInputMap | undefined
  /** Callback wired to Ignition's `ComponentModelDelegate` for `writeTag` actions. */
  readonly onWriteTag?: ((tagKey: string, value: unknown) => Promise<void> | void) | undefined
  /** Optional custom `fetch` implementation for tests or mock Gateway harnesses. */
  readonly fetch?: typeof fetch | undefined
  /** Optional pre-constructed `EnterpriseOne` client override (primarily for tests). */
  readonly enterpriseOne?: IgnitionGatewayEnterpriseOne | undefined
}

export interface IgnitionStackHostProps {
  readonly playerProps: E1StackPlayerProps
  readonly emitEvent?: IgnitionEventEmitter | undefined
}

interface ReauthState {
  open: boolean
  username: string
  password: string
  environment: string
  busy: boolean
  error: string | undefined
}

function isDarkPerspectiveTheme(theme: string | undefined): boolean {
  return theme !== undefined && theme.trim().toLowerCase().includes('dark')
}

function resolveBakedSpec(raw: StackSpec | string | undefined): {
  readonly spec?: StackSpec | undefined
  readonly error?: string | undefined
} {
  if (raw === undefined) {
    return {}
  }
  let candidate: unknown = raw
  if (typeof raw === 'string') {
    if (raw.trim() === '') {
      return {}
    }
    try {
      candidate = JSON.parse(raw) as unknown
    } catch {
      return { error: 'bakedSpec is not valid JSON.' }
    }
  }
  const parsed = parseStackSpec(candidate)
  return parsed.ok
    ? { spec: parsed.spec }
    : { error: `Invalid bakedSpec: ${parsed.errors.join(' ')}` }
}

function resolveActiveSpec(
  props: E1StackPlayerProps,
  selectedCatalogId: string,
): { readonly spec?: StackSpec | undefined; readonly error?: string | undefined } {
  if (props.mode === 'catalog') {
    const list = props.catalogSpecs ?? []
    const chosen =
      list.find((item) => item.meta.id === (selectedCatalogId || props.stackId)) ?? list[0]
    if (chosen !== undefined) {
      return { spec: chosen }
    }
    return { error: 'No published Stacks are available in this station catalog.' }
  }
  const baked = resolveBakedSpec(props.bakedSpec)
  if (baked.spec !== undefined || baked.error !== undefined) {
    return baked
  }
  const fallback = (props.catalogSpecs ?? []).find((item) => item.meta.id === props.stackId)
  return fallback !== undefined
    ? { spec: fallback }
    : { error: 'Configure bakedSpec or switch mode to "catalog" in Ignition Designer.' }
}

function emitActivityToPerspective(
  entry: ActivityLogEntry,
  emitEvent: IgnitionEventEmitter | undefined,
): void {
  if (emitEvent === undefined || entry.mode !== 'mutation') {
    return
  }
  const payload = {
    orchestration: entry.orchestration,
    label: entry.label,
    status: entry.status,
    durationMs: entry.durationMs,
    message: entry.message,
    timestamp: entry.timestamp,
  }
  if (entry.status === 'success') {
    emitEvent('onMutationSuccess', payload)
  } else if (entry.status === 'unknown') {
    emitEvent('onMutationUnconfirmed', payload)
  } else {
    emitEvent('onMutationFailure', payload)
  }
}

function renderInlineReauthModal(
  reauth: ReauthState,
  onChange: () => void,
  onSubmit: () => void,
): RemixNode {
  if (!reauth.open) {
    return null
  }
  return (
    <ModalDialog
      title="JD Edwards session expired"
      onCancel={() => {
        reauth.open = false
        reauth.password = ''
        onChange()
      }}
      footer={
        <>
          <Button
            variant="secondary"
            disabled={reauth.busy}
            onPress={() => {
              reauth.open = false
              reauth.password = ''
              onChange()
            }}
          >
            Cancel
          </Button>
          <Button variant="primary" disabled={reauth.busy} onPress={onSubmit}>
            {reauth.busy ? 'Signing in…' : 'Sign in & resume'}
          </Button>
        </>
      }
    >
      <div mix={reauthForm}>
        <p mix={reauthCopy}>
          Your JD Edwards AIS session timed out. Sign in below to refresh the Gateway session
          without losing your unsaved screen entries.
        </p>
        {reauth.error ? (
          <Banner tone="danger" headline="Sign-in failed" guidance={reauth.error} />
        ) : null}
        <TextField
          id="e1-ign-reauth-user"
          label="JD Edwards User ID"
          value={reauth.username}
          onChange={(value) => {
            reauth.username = value
            reauth.error = undefined
            onChange()
          }}
        />
        <TextField
          id="e1-ign-reauth-pass"
          label="Password"
          type="password"
          value={reauth.password}
          onChange={(value) => {
            reauth.password = value
            reauth.error = undefined
            onChange()
          }}
        />
        <TextField
          id="e1-ign-reauth-env"
          label="Environment (optional)"
          value={reauth.environment}
          placeholder="JPD920"
          onChange={(value) => {
            reauth.environment = value
            onChange()
          }}
        />
      </div>
    </ModalDialog>
  )
}

interface HostConnections {
  key: string
  e1: IgnitionGatewayEnterpriseOne | undefined
  runtimeEnv: StackRuntimeEnv | undefined
  tagBridge: PerspectiveTagBridge
}

function connectionKeyFor(props: E1StackPlayerProps): string {
  const base = props.basePath ?? '/data/e1-stacks'
  const profile = props.connectionProfile ?? 'default'
  const station = props.stationKey ?? 'hmi-station'
  return `${base}|${profile}|${station}`
}

function ensureHostConnections(
  conn: HostConnections,
  props: E1StackPlayerProps,
  onSessionExpired: () => void,
): { readonly e1: IgnitionGatewayEnterpriseOne; readonly runtimeEnv: StackRuntimeEnv } {
  const key = connectionKeyFor(props)
  const keyChanged = conn.key !== key
  if (props.enterpriseOne !== undefined) {
    conn.e1 = props.enterpriseOne
  } else if (conn.e1 === undefined || keyChanged) {
    conn.e1 = createIgnitionGatewayClient({
      basePath: props.basePath,
      connectionProfile: props.connectionProfile,
      stationKey: props.stationKey,
      user: props.user ?? { userId: '' },
      csrfToken: props.csrfToken,
      fetch: props.fetch,
      onSessionExpired,
    })
  } else if (props.user !== undefined) {
    conn.e1.setUser(props.user)
  }
  if (conn.runtimeEnv === undefined || keyChanged) {
    conn.key = key
    conn.runtimeEnv = createIgnitionRuntimeEnv({
      basePath: props.basePath,
      stationKey: props.stationKey ?? 'hmi-station',
      csrfToken: props.csrfToken,
      tagBridge: conn.tagBridge,
      fetch: props.fetch,
    })
  }
  return { e1: conn.e1, runtimeEnv: conn.runtimeEnv }
}

/**
 * Pure Remix 3 host rendered inside Ignition Perspective's `E1StackPlayerBridge`.
 * Preserves unsaved `StackSession` state across inline `444` re-authentication and live tag ticks.
 */
export function IgnitionStackHost(handle: Handle<IgnitionStackHostProps>) {
  let selectedCatalogId = ''
  let lastCardId = ''
  let writeTagHandler = handle.props.playerProps.onWriteTag
  const tagBridge = createPerspectiveTagBridge((tagKey, value) => writeTagHandler?.(tagKey, value))
  const conn: HostConnections = { key: '', e1: undefined, runtimeEnv: undefined, tagBridge }
  const reauth: ReauthState = {
    open: false,
    username: handle.props.playerProps.user?.userId ?? '',
    password: '',
    environment: handle.props.playerProps.user?.environment ?? '',
    busy: false,
    error: undefined,
  }
  const render = () => requestRender(handle)

  const openReauth = () => {
    reauth.open = true
    reauth.username = reauth.username || (handle.props.playerProps.user?.userId ?? '')
    reauth.error = undefined
    render()
  }

  const submitReauth = () => {
    if (conn.e1 === undefined || reauth.username.trim() === '' || reauth.password === '') {
      reauth.error = 'Enter both your JD Edwards user ID and password.'
      render()
      return
    }
    reauth.busy = true
    reauth.error = undefined
    render()
    void conn.e1
      .authenticateSession({
        username: reauth.username.trim(),
        password: reauth.password,
        environment: reauth.environment.trim() || undefined,
      })
      .then(() => {
        reauth.open = false
        reauth.password = ''
        reauth.busy = false
        render()
      })
      .catch((caught: unknown) => {
        reauth.busy = false
        reauth.error = caught instanceof Error ? caught.message : String(caught)
        render()
      })
  }

  return () => {
    const props = handle.props.playerProps
    writeTagHandler = props.onWriteTag
    tagBridge.syncInputs(props.tagInputs)
    const { e1, runtimeEnv } = ensureHostConnections(conn, props, openReauth)
    const { spec, error } = resolveActiveSpec(props, selectedCatalogId)
    const isDark = isDarkPerspectiveTheme(props.theme)
    const catalogSpecs = props.catalogSpecs ?? []

    return (
      <div
        data-e1-ignition-theme={isDark ? 'dark' : 'light'}
        mix={[hostShell, isDark ? darkThemeScope : undefined]}
      >
        {props.mode === 'catalog' && catalogSpecs.length > 1 ? (
          <div mix={catalogBar}>
            <SelectField
              id="e1-ign-catalog-select"
              label="Active Stack"
              value={spec?.meta.id ?? selectedCatalogId}
              options={catalogSpecs.map((item) => ({
                value: item.meta.id,
                label: item.meta.title,
              }))}
              onChange={(nextId) => {
                selectedCatalogId = nextId
                render()
              }}
            />
          </div>
        ) : null}

        {spec === undefined ? (
          <StateScreen
            icon="alert"
            tone="warning"
            title="E1 Stack Player not configured"
            message={error ?? 'Provide a validated StackSpec to run on this HMI screen.'}
          />
        ) : (
          <StackRenderer
            spec={spec}
            enterpriseOne={e1}
            roles={props.roles}
            viewport={props.viewport ?? 'hmi'}
            tagBridge={tagBridge}
            gatewayConnected={props.gatewayConnected ?? true}
            runtimeEnv={runtimeEnv}
            onActivity={(entry) => emitActivityToPerspective(entry, handle.props.emitEvent)}
            onStateChange={(snap) => {
              if (snap.cardId !== lastCardId) {
                lastCardId = snap.cardId
                handle.props.emitEvent?.('onCardChanged', {
                  stackId: spec.meta.id,
                  cardId: snap.cardId,
                })
              }
            }}
          />
        )}

        {renderInlineReauthModal(reauth, render, submitReauth)}
      </div>
    )
  }
}

const hostShell = css({
  background: color.page,
  color: color.text,
  padding: '12px',
  minHeight: '100%',
  boxSizing: 'border-box',
  display: 'grid',
  gap: '10px',
  alignContent: 'start',
})
const catalogBar = css({
  padding: '8px 10px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const reauthForm = css({ display: 'grid', gap: '10px' })
const reauthCopy = css({ margin: 0, fontSize: '13px', color: color.textSecondary, lineHeight: 1.5 })
