import {
  createStudioReadClient,
  createStudioWriteClient,
  type StudioGatewayStatusInfo,
  type StudioReadClient,
  type StudioWriteClient,
} from '@tamesystems/rondo-orchestrator/core'
import type { DirectAisConnection } from './DirectAisConnectModal.tsx'

function effectiveDirectConnectionRole(conn: DirectAisConnection): string {
  return (
    conn.enterpriseOne.user.role?.trim() ||
    conn.tokenSession?.user.role?.trim() ||
    conn.enterpriseOne.user.roles?.[0]?.trim() ||
    '*ALL'
  )
}

export function isSameDirectConnectionScope(
  prev: DirectAisConnection | undefined,
  next: DirectAisConnection,
): boolean {
  if (prev === undefined) {
    return false
  }
  return (
    prev.endpoint === next.endpoint &&
    prev.enterpriseOne.user.userId === next.enterpriseOne.user.userId &&
    (prev.enterpriseOne.user.environment ?? '') === (next.enterpriseOne.user.environment ?? '') &&
    effectiveDirectConnectionRole(prev) === effectiveDirectConnectionRole(next)
  )
}

export function shouldHandleDirectConnectionExpiry(
  active: DirectAisConnection | undefined,
  expired?: DirectAisConnection,
): boolean {
  if (active === undefined) {
    return false
  }
  return expired === undefined || active === expired
}

// An absent AIS environment must stay unknown through both clients. A development default grants writes.
export function buildDirectStudioClients(
  session: NonNullable<DirectAisConnection['tokenSession']>,
  onSessionExpired: () => void,
): { readonly readClient: StudioReadClient; readonly writeClient: StudioWriteClient } {
  const allowInsecureHttp =
    session.endpoint.startsWith('http://localhost') ||
    session.endpoint.startsWith('http://127.0.0.1')
  const studioSession = {
    endpoint: session.endpoint,
    token: session.token,
    username: session.user.userId,
    environment: session.user.environment?.trim() ?? '',
    role: session.user.role ?? '*ALL',
    deviceName: session.deviceName,
  }
  const readClient = createStudioReadClient({
    allowInsecureHttp,
    session: studioSession,
    onSessionExpired,
  })
  const writeClient = createStudioWriteClient({
    allowInsecureHttp,
    session: studioSession,
    readClient,
    onSessionExpired,
  })
  return { readClient, writeClient }
}

export function buildDevGatewayStudioClients(
  gw: StudioGatewayStatusInfo,
  defaultUser: string | undefined,
): {
  readonly readClient: StudioReadClient
  readonly writeClient: StudioWriteClient
} {
  const studioSession = {
    endpoint: gw.mountPath,
    token: '',
    username: gw.username ?? defaultUser ?? 'JDE',
    environment: gw.environment,
    role: '*ALL',
    deviceName: 'JDE__Studio',
  }
  const readClient = createStudioReadClient({ session: studioSession })
  const writeClient = createStudioWriteClient({
    session: studioSession,
    readClient,
    policy: gw.writesAllowed ? undefined : { allowedEnvironmentPattern: /^$/ },
  })
  return { readClient, writeClient }
}
