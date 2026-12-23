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

function connectOidcStandalone(params: {
  readonly endpoint: string
  readonly allowHttp: boolean
  readonly username: string
  readonly bearerToken?: string | undefined
  readonly environment?: string | undefined
  readonly role?: string | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
  readonly onSessionExpired?: (() => void) | undefined
}): DirectAisConnection {
  const token = params.bearerToken?.trim() ?? ''
  if (token === '') {
    throw new Error('Enter an OAuth 2.0 / OIDC Bearer access token.')
  }
  const env = params.environment?.trim()
  const role = params.role?.trim()
  const enterpriseOne = connectAisRest({
    baseUrl: params.endpoint,
    fetch: params.fetch,
    allowInsecureHttp: params.allowHttp,
    onSessionExpired: params.onSessionExpired,
    auth: {
      mode: 'bearer',
      getAccessToken: () => token,
      user: {
        userId: params.username.trim() || 'OIDC_STUDIO_USER',
        ...(env ? { environment: env } : {}),
        ...(role ? { role } : {}),
      },
      deviceName: DEFAULT_DEVICE_NAME,
      ...(env ? { environment: env } : {}),
      ...(role ? { role } : {}),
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
  readonly fetch?: typeof globalThis.fetch | undefined
  readonly onSessionExpired?: (() => void) | undefined
}): Promise<DirectAisConnection> {
  const allowHttp =
    params.baseUrl.startsWith('http://localhost') || params.baseUrl.startsWith('http://127.0.0.1')
  const endpoint = parseAisEndpoint(params.baseUrl, { allowInsecureHttp: allowHttp })
  if (params.mode === 'oidc') {
    return connectOidcStandalone({ ...params, endpoint, allowHttp })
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
  error: string | undefined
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
        hint="Must use HTTPS (localhost allowed for local dev proxies). AIS CORS must allow this Studio origin."
        onChange={(v) => {
          st.baseUrl = v
          rerender()
        }}
      />
      <TextField
        id="direct-ais-user"
        label="JD Edwards User ID"
        value={st.username}
        placeholder="JDE"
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
          label="Environment (Optional)"
          value={st.environment}
          placeholder="JDV920"
          onChange={(v) => {
            st.environment = v
            rerender()
          }}
        />
        <TextField
          id="direct-ais-role"
          label="Role (Optional)"
          value={st.role}
          placeholder="*ALL"
          onChange={(v) => {
            st.role = v
            rerender()
          }}
        />
      </div>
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
  }
  const rerender = () => requestRender(handle)

  const handleConnect = async () => {
    st.busy = true
    st.error = undefined
    rerender()
    try {
      const created: { current?: DirectAisConnection } = {}
      const connection = await connectStandaloneAis({
        ...st,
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
      st.error = /could not reach|failed to fetch|network/i.test(rawMsg)
        ? `${rawMsg} Check that AIS allows browser CORS from this origin and that any self-signed HTTPS certificate is trusted (or use the Vite dev proxy in .env.local).`
        : rawMsg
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
            Sign in directly to any JD Edwards EnterpriseOne AIS REST server (Tools 9.2+) so you can
            discover orchestrations, query DataBrowse tables, and test E1 &amp; Android apps without
            deploying Studio inside JAS. Credentials stay in memory for this browser tab only.
          </p>
          {renderConnectionStatusBanner(props)}
          {st.error ? (
            <Banner tone="danger" headline="Connection failed" guidance={st.error} />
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
const footerRow = css({ display: 'flex', justifyContent: 'flex-end', gap: '8px' })
