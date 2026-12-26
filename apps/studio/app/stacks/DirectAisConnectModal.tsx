import { css, type Handle } from 'remix/component'

import {
  connectAisRest,
  createAisTokenAuthClient,
  parseAisEndpoint,
  type AisTokenSession,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import {
  Banner,
  Button,
  color,
  Icon,
  ModalDialog,
  muted,
  requestRender,
  SegmentedControl,
  TextField,
  typeScale,
} from '@tamesystems/rondo-ui'

export type DirectAisAuthMode = 'token' | 'oidc'

export interface DirectAisConnection {
  readonly mode: DirectAisAuthMode
  readonly endpoint: string
  readonly enterpriseOne: EnterpriseOne
  readonly tokenSession?: AisTokenSession | undefined
}

export interface DirectAisConnectModalProps {
  readonly initialEndpoint?: string | undefined
  readonly activeConnection?: DirectAisConnection | undefined
  readonly devProxyActive?: boolean | undefined
  readonly devProxyEnv?: string | undefined
  readonly onSessionExpired?: ((connection?: DirectAisConnection) => void) | undefined
  readonly onConnected: (connection: DirectAisConnection) => void
  readonly onDisconnect?: (() => void) | undefined
  readonly onClose: () => void
}

const DEFAULT_DEVICE_NAME = 'E1StacksStudio'

async function fetchServerConfirmedOidcIdentity(options: {
  readonly endpoint: string
  readonly token: string
  readonly fetchFn: typeof globalThis.fetch
}): Promise<{
  readonly userId?: string | undefined
  readonly environment?: string | undefined
  readonly role?: string | undefined
}> {
  const res = await options.fetchFn(`${options.endpoint}/v2/defaultconfig`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${options.token}`,
    },
    body: JSON.stringify({}),
  })
  if (res.status === 401 || res.status === 403 || res.status === 444) {
    throw new Error(
      `AIS rejected the OIDC Bearer token while confirming identity (HTTP ${res.status}).`,
    )
  }
  if (!res.ok) {
    throw new Error(`Could not confirm OIDC identity with AIS (HTTP ${res.status}).`)
  }
  const body = (await res.json()) as Record<string, unknown>
  const userInfo =
    typeof body.userInfo === 'object' && body.userInfo !== null
      ? (body.userInfo as Record<string, unknown>)
      : undefined
  const readStr = (obj: Record<string, unknown> | undefined, key: string): string | undefined => {
    const val = obj?.[key]
    return typeof val === 'string' && val.trim() !== '' ? val.trim() : undefined
  }
  return {
    userId: readStr(userInfo, 'alphaName') ?? readStr(body, 'username') ?? readStr(body, 'userId'),
    environment: readStr(body, 'environment') ?? readStr(body, 'defaultEnvironment'),
    role: readStr(body, 'role') ?? readStr(body, 'defaultRole'),
  }
}

async function resolveOidcIdentity(params: {
  readonly endpoint: string
  readonly token: string
  readonly username: string
  readonly environment?: string | undefined
  readonly role?: string | undefined
  readonly confirmServerIdentity?: boolean | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
}): Promise<{
  readonly userId: string
  readonly env?: string | undefined
  readonly role?: string | undefined
}> {
  let userId = params.username.trim() || 'OIDC_STUDIO_USER'
  let env = params.environment?.trim() || undefined
  let role = params.role?.trim() || undefined
  if (params.confirmServerIdentity === true) {
    const fetchFn = params.fetch ?? globalThis.fetch.bind(globalThis)
    const confirmed = await fetchServerConfirmedOidcIdentity({
      endpoint: params.endpoint,
      token: params.token,
      fetchFn,
    })
    userId = confirmed.userId ?? userId
    env = confirmed.environment ?? env
    role = confirmed.role ?? role
  }
  return { userId, env, role }
}

async function connectOidcStandalone(params: {
  readonly endpoint: string
  readonly allowHttp: boolean
  readonly username: string
  readonly bearerToken?: string | undefined
  readonly environment?: string | undefined
  readonly role?: string | undefined
  readonly confirmServerIdentity?: boolean | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
  readonly onSessionExpired?: (() => void) | undefined
}): Promise<DirectAisConnection> {
  const token = params.bearerToken?.trim() ?? ''
  if (token === '') {
    throw new Error('Enter an OAuth 2.0 / OIDC Bearer access token.')
  }
  const { userId, env, role } = await resolveOidcIdentity({ ...params, token })
  const envFields = {
    ...(env ? { environment: env } : {}),
    ...(role ? { role } : {}),
  }
  const enterpriseOne = connectAisRest({
    baseUrl: params.endpoint,
    fetch: params.fetch,
    allowInsecureHttp: params.allowHttp,
    onSessionExpired: params.onSessionExpired,
    auth: {
      mode: 'bearer',
      getAccessToken: () => token,
      user: { userId, ...envFields },
      deviceName: DEFAULT_DEVICE_NAME,
      ...envFields,
    },
  })
  return { mode: 'oidc', endpoint: params.endpoint, enterpriseOne }
}

/** Authenticates directly against a standalone JDE AIS server using token auth or OIDC Bearer JWT. */
export async function connectStandaloneAis(params: {
  readonly mode: DirectAisAuthMode
  readonly baseUrl: string
  readonly username: string
  readonly password?: string | undefined
  readonly bearerToken?: string | undefined
  readonly environment?: string | undefined
  readonly role?: string | undefined
  readonly confirmServerIdentity?: boolean | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
  readonly onSessionExpired?: (() => void) | undefined
}): Promise<DirectAisConnection> {
  const allowHttp =
    params.baseUrl.startsWith('http://localhost') || params.baseUrl.startsWith('http://127.0.0.1')
  const endpoint = parseAisEndpoint(params.baseUrl, { allowInsecureHttp: allowHttp })
  if (params.mode === 'oidc') {
    return await connectOidcStandalone({ ...params, endpoint, allowHttp })
  }
  const username = params.username.trim()
  const password = params.password ?? ''
  if (username === '' || password === '') {
    throw new Error('Enter both a JD Edwards user ID and password.')
  }
  const authClient = createAisTokenAuthClient({
    baseUrl: endpoint,
    deviceName: DEFAULT_DEVICE_NAME,
    fetch: params.fetch,
    allowInsecureHttp: allowHttp,
  })
  const session = await authClient.login({
    username,
    password,
    environment: params.environment?.trim() || undefined,
    role: params.role?.trim() || undefined,
  })
  return {
    mode: 'token',
    endpoint: session.endpoint,
    tokenSession: session,
    enterpriseOne: connectAisRest({
      baseUrl: session.endpoint,
      fetch: params.fetch,
      allowInsecureHttp: allowHttp,
      onSessionExpired: params.onSessionExpired,
      auth: { mode: 'token', session },
    }),
  }
}

interface DirectAisFormState {
  mode: DirectAisAuthMode
  baseUrl: string
  username: string
  password: string
  bearerToken: string
  environment: string
  role: string
  busy: boolean
  /** Plain guidance for the banner, and the raw error when the guidance replaces it. */
  error: { readonly guidance: string; readonly detail?: string | undefined } | undefined
  originCopy: 'idle' | 'copied' | 'failed'
}

function copyStudioOrigin(st: DirectAisFormState, rerender: () => void): void {
  const settle = (outcome: 'copied' | 'failed') => {
    st.originCopy = outcome
    rerender()
  }
  const clipboard = navigator.clipboard
  if (clipboard === undefined) {
    settle('failed')
    return
  }
  void clipboard.writeText(window.location.origin).then(
    () => settle('copied'),
    () => settle('failed'),
  )
}

const STUDIO_DV_ENV_RE = /^j?dv\d*[a-z0-9_-]*$/i
const STUDIO_PD_ENV_RE =
  /^(?:j?pd\d*[a-z0-9_-]*|prod[a-z0-9_-]*|.*(?:^|[_-])prod(?:[_-]|$).*|.*production.*|[a-z0-9_-]*pd\d+[a-z0-9_-]*|[a-z0-9_-]+[_-]pd)$/i
const STUDIO_PY_ENV_RE =
  /^(?:j?py\d*[a-z0-9_-]*|proto[a-z0-9_-]*|.*prototype.*|[a-z0-9_-]*py\d+[a-z0-9_-]*|[a-z0-9_-]+[_-]py)$/i

/** Names the path code a JDE environment name points at when it is prototype or production. */
export function riskyPathCode(environment: string): 'PY' | 'PD' | undefined {
  const trimmed = environment.trim()
  if (trimmed === '' || STUDIO_DV_ENV_RE.test(trimmed)) {
    return undefined
  }
  if (STUDIO_PD_ENV_RE.test(trimmed)) {
    return 'PD'
  }
  if (STUDIO_PY_ENV_RE.test(trimmed)) {
    return 'PY'
  }
  return undefined
}

function renderEnvironmentWarning(environment: string) {
  const name = environment.trim().toUpperCase()
  const pathCode = riskyPathCode(name)
  if (pathCode === undefined) {
    return null
  }
  return (
    <Banner
      tone="warning"
      headline={`${name} looks like a ${pathCode === 'PD' ? 'production' : 'prototype'} (${pathCode}) environment`}
      guidance="What you run or publish from Studio after you sign in reaches this environment. Sign in to a DV environment to build and test."
    />
  )
}

function renderDirectAisFormFields(st: DirectAisFormState, rerender: () => void) {
  return (
    <>
      <SegmentedControl<DirectAisAuthMode>
        ariaLabel="Authentication mode"
        role="tablist"
        value={st.mode}
        options={[
          { value: 'token', label: 'JDE AIS Login' },
          { value: 'oidc', label: 'OAuth 2.0 / OIDC Bearer' },
        ]}
        onChange={(mode) => {
          st.mode = mode
          st.error = undefined
          rerender()
        }}
      />
      <TextField
        id="direct-ais-url"
        label="AIS Server URL (HTTPS)"
        value={st.baseUrl}
        placeholder="https://ais.company.com"
        hint="Must use HTTPS (use your AIS server URL)."
        onChange={(v) => {
          st.baseUrl = v
          rerender()
        }}
      />
      <div mix={[muted, originRow]}>
        <span>AIS CORS must allow this Studio origin:</span>
        <code>{window.location.origin}</code>
        <Button variant="ghost" size="sm" onPress={() => copyStudioOrigin(st, rerender)}>
          {st.originCopy === 'copied' ? 'Copied' : 'Copy origin'}
        </Button>
        {st.originCopy === 'failed' ? (
          <span>Could not copy. Select the origin and copy it yourself.</span>
        ) : null}
      </div>
      <TextField
        id="direct-ais-user"
        label="JD Edwards User ID"
        value={st.username}
        onChange={(v) => {
          st.username = v
          rerender()
        }}
      />
      {st.mode === 'token' ? (
        <TextField
          id="direct-ais-password"
          type="password"
          label="Password"
          value={st.password}
          placeholder="Enter password"
          onChange={(v) => {
            st.password = v
            rerender()
          }}
        />
      ) : (
        <TextField
          id="direct-ais-bearer"
          type="password"
          label="OIDC Bearer Access Token"
          value={st.bearerToken}
          placeholder="Paste OAuth 2.0 / OIDC JWT"
          onChange={(v) => {
            st.bearerToken = v
            rerender()
          }}
        />
      )}
      <div mix={twoUp}>
        <TextField
          id="direct-ais-env"
          label="Environment (optional)"
          value={st.environment}
          placeholder="e.g. JDV920"
          onChange={(v) => {
            st.environment = v
            rerender()
          }}
        />
        <TextField
          id="direct-ais-role"
          label="Role (optional)"
          value={st.role}
          placeholder="e.g. *ALL"
          onChange={(v) => {
            st.role = v
            rerender()
          }}
        />
      </div>
      {renderEnvironmentWarning(st.environment)}
    </>
  )
}

function renderConnectionStatusBanner(props: DirectAisConnectModalProps) {
  if (props.activeConnection) {
    const env = props.activeConnection.enterpriseOne.user.environment
    return (
      <Banner
        tone="success"
        headline={`Connected to ${props.activeConnection.endpoint}`}
        guidance={`Signed in as ${props.activeConnection.enterpriseOne.user.userId}${env ? ` (${env})` : ''}.`}
      />
    )
  }
  if (props.devProxyActive) {
    return (
      <Banner
        tone="info"
        headline={`Connected via Vite dev AIS proxy${props.devProxyEnv ? ` (${props.devProxyEnv})` : ''}`}
        guidance="Requests are forwarded server-side using your local .env.local credentials without browser CORS limits. You can still sign in to another AIS server below to override it."
      />
    )
  }
  return null
}

/** Standalone Studio sign-in dialog connecting directly to any EnterpriseOne AIS REST server. */
export function DirectAisConnectModal(handle: Handle<DirectAisConnectModalProps>) {
  const st: DirectAisFormState = {
    mode: 'token',
    baseUrl: handle.props.initialEndpoint ?? handle.props.activeConnection?.endpoint ?? '',
    username: handle.props.activeConnection?.enterpriseOne.user.userId ?? '',
    password: '',
    bearerToken: '',
    environment: handle.props.activeConnection?.enterpriseOne.user.environment ?? '',
    role: handle.props.activeConnection?.enterpriseOne.user.role ?? '',
    busy: false,
    error: undefined,
    originCopy: 'idle',
  }
  const rerender = () => requestRender(handle)

  const handleConnect = async () => {
    const { baseUrl } = st
    st.busy = true
    st.error = undefined
    rerender()
    try {
      const created: { current?: DirectAisConnection } = {}
      const connection = await connectStandaloneAis({
        ...st,
        baseUrl,
        confirmServerIdentity: st.mode === 'oidc',
        onSessionExpired: handle.props.onSessionExpired
          ? () => handle.props.onSessionExpired?.(created.current)
          : undefined,
      })
      created.current = connection
      st.password = ''
      st.bearerToken = ''
      st.busy = false
      handle.props.onConnected(connection)
    } catch (caught: unknown) {
      const rawMsg =
        caught instanceof Error ? caught.message : 'Unable to connect to JD Edwards AIS.'
      const cause = caught instanceof Error ? caught.cause : undefined
      st.error = /could not reach|failed to fetch|network/i.test(rawMsg)
        ? {
            // A plain http:// address has no certificate to distrust.
            guidance: baseUrl.startsWith('http://')
              ? 'Studio could not reach the HTTP AIS endpoint. Check that the AIS server is running at this address and that its CORS allowlist includes this Studio origin.'
              : 'Studio could not reach the AIS server. Ask your CNC or IT team to add this Studio origin to the AIS CORS allowlist and to confirm the AIS server presents a TLS certificate this browser trusts.',
            detail: `${rawMsg}${cause instanceof Error ? ` (${cause.name}: ${cause.message})` : ''}`,
          }
        : { guidance: rawMsg }
      st.busy = false
      rerender()
    }
  }

  return () => {
    const props = handle.props
    return (
      <ModalDialog
        title="Connect Studio to JD Edwards AIS"
        onCancel={props.onClose}
        footer={
          <div mix={footerRow}>
            {props.activeConnection && props.onDisconnect ? (
              <Button variant="ghost" size="sm" onPress={props.onDisconnect}>
                Disconnect
              </Button>
            ) : null}
            {st.baseUrl.trim() === '' ? (
              <span mix={[muted, footerHint]}>Enter the AIS server URL to connect</span>
            ) : null}
            <Button variant="secondary" size="sm" onPress={props.onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={st.busy || st.baseUrl.trim() === ''}
              onPress={() => {
                void handleConnect()
              }}
            >
              <Icon name="check" size={14} />
              {st.busy ? 'Connecting…' : 'Connect to AIS'}
            </Button>
          </div>
        }
      >
        <div mix={formGrid}>
          <p mix={[muted, introCopy]}>
            {
              'Sign in with your JDE user. Rondo uses your existing roles and F00950 / F00950W (UDO) security. Credentials stay in this tab.'
            }
          </p>
          {renderConnectionStatusBanner(props)}
          {st.error ? (
            <Banner
              tone="danger"
              headline="Connection failed"
              guidance={st.error.guidance}
              action={
                st.error.detail ? (
                  <details mix={errorDetails}>
                    <summary>Technical details</summary>
                    <code>{st.error.detail}</code>
                  </details>
                ) : undefined
              }
            />
          ) : null}
          {renderDirectAisFormFields(st, rerender)}
        </div>
      </ModalDialog>
    )
  }
}

const formGrid = css({ display: 'grid', gap: '12px' })
const introCopy = css({ margin: 0, fontSize: typeScale.sm, lineHeight: 1.5 })
const twoUp = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: '10px',
})
const originRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
  fontSize: typeScale.sm,
})
const footerRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'flex-end',
  alignItems: 'center',
  gap: '8px',
})
const footerHint = css({ fontSize: typeScale.xs })
// Spans the banner on a row of its own, under the guidance.
const errorDetails = css({
  flex: '1 1 100%',
  minWidth: 0,
  fontSize: typeScale.xs,
  '& > summary': { cursor: 'pointer', fontWeight: 600 },
  '& > code': { display: 'block', marginTop: '4px', color: color.text, overflowWrap: 'anywhere' },
})
