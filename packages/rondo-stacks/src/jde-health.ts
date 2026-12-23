import {
  fetchUdcOptions,
  listMediaObjects,
  type DiscoveredOrchestration,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'

import { DEFAULT_STACK_CATALOG_CONFIG, type StackCatalogConfig } from './jde-catalog.ts'

// Read-only JD Edwards EnterpriseOne connection & setup health check verifying AIS
// capabilities, /discover.ais, Mode A catalog UDO presence, F0005 DataBrowse, and F00165.

export type JdeHealthCheckStatus = 'pass' | 'warn' | 'fail' | 'unavailable'

export interface JdeHealthCheckItem {
  readonly id: 'capabilities' | 'discover' | 'catalog' | 'databrowse' | 'mediaObjects'
  readonly label: string
  readonly status: JdeHealthCheckStatus
  readonly detail: string
  /** What to do about a check that did not pass. */
  readonly fix?: string | undefined
}

export interface JdeHealthReport {
  readonly checkedAt: string
  readonly userId: string
  readonly environment?: string | undefined
  readonly overall: 'ready' | 'partial' | 'blocked' | 'disconnected'
  readonly checks: readonly JdeHealthCheckItem[]
  readonly missingCatalogObjects: readonly string[]
}

function errorText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

const CONNECT_FIX = 'Connect to JDE with your AIS server address, then re-run the checks.'
const CNC_FIX =
  'Ask your CNC administrator to check the AIS server address, TLS certificate and CORS.'

async function probeCapabilities(e1: EnterpriseOne): Promise<JdeHealthCheckItem> {
  if (e1.client.capabilities === undefined) {
    return {
      id: 'capabilities',
      label: 'AIS Capabilities (/capabilities.ais)',
      status: 'unavailable',
      detail: 'This connection cannot read /capabilities.ais.',
      fix: CONNECT_FIX,
    }
  }
  try {
    const caps = await e1.client.capabilities()
    const count = caps.capabilities.length
    return {
      id: 'capabilities',
      label: 'AIS Capabilities (/capabilities.ais)',
      status: 'pass',
      detail: `Connected to AIS (${count} advertised ${count === 1 ? 'capability' : 'capabilities'}).`,
    }
  } catch (caught: unknown) {
    return {
      id: 'capabilities',
      label: 'AIS Capabilities (/capabilities.ais)',
      status: 'fail',
      detail: `AIS capabilities probe failed: ${errorText(caught)}`,
      fix: CNC_FIX,
    }
  }
}

async function probeDiscovery(e1: EnterpriseOne): Promise<{
  readonly item: JdeHealthCheckItem
  readonly discovered?: readonly DiscoveredOrchestration[]
}> {
  if (e1.client.discover === undefined) {
    return {
      item: {
        id: 'discover',
        label: 'Orchestration Discovery (/discover.ais)',
        status: 'unavailable',
        detail: 'This connection cannot list orchestrations; enter orchestration names by hand.',
        fix: CONNECT_FIX,
      },
    }
  }
  try {
    const list = await e1.client.discover()
    return {
      discovered: list,
      item: {
        id: 'discover',
        label: 'Orchestration Discovery (/discover.ais)',
        status: 'pass',
        detail: `Discovered ${list.length} authorized ${list.length === 1 ? 'orchestration' : 'orchestrations'}.`,
      },
    }
  } catch (caught: unknown) {
    return {
      item: {
        id: 'discover',
        label: 'Orchestration Discovery (/discover.ais)',
        status: 'fail',
        detail: `Discovery failed: ${errorText(caught)}`,
        fix: 'Ask your CNC administrator to grant this user access to orchestration discovery.',
      },
    }
  }
}

function evaluateModeACatalog(
  discovered: readonly DiscoveredOrchestration[] | undefined,
  config: StackCatalogConfig,
): { readonly item: JdeHealthCheckItem; readonly missing: readonly string[] } {
  const required = [
    config.userRolesOrchestration,
    config.stackListOrchestration,
    config.stackSpecOrchestration,
    config.publishOrchestration ?? 'E1STACKS_ORCH_PUBLISH',
  ]
  if (discovered === undefined) {
    return {
      missing: required,
      item: {
        id: 'catalog',
        label: 'Rondo Player catalog orchestrations',
        status: 'unavailable',
        detail: 'The catalog check reads the orchestration discovery list, which did not load.',
        fix: 'Get orchestration discovery passing first, then re-run the checks.',
      },
    }
  }
  const names = new Set(discovered.map((o) => o.name.toUpperCase()))
  const missing = required.filter((name) => !names.has(name.toUpperCase()))
  if (missing.length === 0) {
    return {
      missing: [],
      item: {
        id: 'catalog',
        label: 'Rondo Player catalog orchestrations',
        status: 'pass',
        detail: 'All 4 catalog orchestrations are installed and authorized.',
      },
    }
  }
  return {
    missing,
    item: {
      id: 'catalog',
      label: 'Rondo Player catalog orchestrations',
      status: 'warn',
      detail: `Missing ${missing.length} catalog orchestration(s): ${missing.join(', ')}.`,
      fix: 'Import the missing orchestrations from docs/jde-setup-kit/ and grant this user access.',
    },
  }
}

async function probeDataBrowse(e1: EnterpriseOne): Promise<JdeHealthCheckItem> {
  if (e1.client.callAISService === undefined) {
    return {
      id: 'databrowse',
      label: 'Table reads and UDCs (F0005)',
      status: 'unavailable',
      detail: 'This connection cannot call the AIS data service.',
      fix: CONNECT_FIX,
    }
  }
  try {
    const rows = await fetchUdcOptions(e1.client, '00', 'SS')
    return {
      id: 'databrowse',
      label: 'Table reads and UDCs (F0005)',
      status: 'pass',
      detail: `Read-only table reads work (${rows.length} UDC 00/SS entries returned).`,
    }
  } catch (caught: unknown) {
    return {
      id: 'databrowse',
      label: 'Table reads and UDCs (F0005)',
      status: 'fail',
      detail: `Table read of F0005 failed: ${errorText(caught)}`,
      fix: 'Ask your CNC administrator to grant this user read access to F0005 through AIS.',
    }
  }
}

async function probeMediaObjects(e1: EnterpriseOne): Promise<JdeHealthCheckItem> {
  if (e1.client.callAISService === undefined) {
    return {
      id: 'mediaObjects',
      label: 'Native Media Objects (F00165)',
      status: 'unavailable',
      detail: 'This connection cannot call the AIS media object service.',
      fix: CONNECT_FIX,
    }
  }
  try {
    await listMediaObjects(e1.client, 'GT4101', ['0'])
    return {
      id: 'mediaObjects',
      label: 'Native Media Objects (F00165)',
      status: 'pass',
      detail: 'AIS Media Object service (/file/list) responded cleanly.',
    }
  } catch (caught: unknown) {
    return {
      id: 'mediaObjects',
      label: 'Native Media Objects (F00165)',
      status: 'warn',
      detail: `Media Object probe returned an error: ${errorText(caught)}`,
      fix: 'Ask your CNC administrator to check F00165 media object security for this user.',
    }
  }
}

function summarizeOverallStatus(checks: readonly JdeHealthCheckItem[]): JdeHealthReport['overall'] {
  if (checks.every((c) => c.status === 'unavailable')) {
    return 'disconnected'
  }
  if (checks.some((c) => c.status === 'fail')) {
    return 'blocked'
  }
  return checks.every((c) => c.status === 'pass') ? 'ready' : 'partial'
}

/** Runs non-destructive read-only diagnostics verifying AIS readiness for E1 Stacks & Android Player. */
export async function runJdeSetupHealthCheck(
  enterpriseOne: EnterpriseOne,
  config: StackCatalogConfig = DEFAULT_STACK_CATALOG_CONFIG,
): Promise<JdeHealthReport> {
  const [caps, disc, browse, mo] = await Promise.all([
    probeCapabilities(enterpriseOne),
    probeDiscovery(enterpriseOne),
    probeDataBrowse(enterpriseOne),
    probeMediaObjects(enterpriseOne),
  ])
  const catalog = evaluateModeACatalog(disc.discovered, config)
  const checks: readonly JdeHealthCheckItem[] = [caps, disc.item, catalog.item, browse, mo]
  return {
    checkedAt: new Date().toISOString(),
    userId: enterpriseOne.user.userId,
    ...(enterpriseOne.user.environment ? { environment: enterpriseOne.user.environment } : {}),
    overall: summarizeOverallStatus(checks),
    checks,
    missingCatalogObjects: catalog.missing,
  }
}
