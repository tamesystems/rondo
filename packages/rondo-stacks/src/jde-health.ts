import {
  fetchUdcOptions,
  listMediaObjects,
  type DiscoveredOrchestration,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'

import { DEFAULT_STACK_CATALOG_CONFIG, type StackCatalogConfig } from './jde-catalog.ts'

// Read-only JD Edwards EnterpriseOne connection & setup health check verifying AIS
// capabilities, /discover.ais, Mode A catalog UDO presence, F0005 DataBrowse, and F00165.

export type JdeHealthCheckStatus = 'pass' | 'warn' | 'fail'

export interface JdeHealthCheckItem {
  readonly id: 'capabilities' | 'discover' | 'catalog' | 'databrowse' | 'mediaObjects'
  readonly label: string
  readonly status: JdeHealthCheckStatus
  readonly detail: string
}

export interface JdeHealthReport {
  readonly checkedAt: string
  readonly userId: string
  readonly environment?: string | undefined
  readonly overall: 'ready' | 'partial' | 'blocked'
  readonly checks: readonly JdeHealthCheckItem[]
  readonly missingCatalogObjects: readonly string[]
}

function errorText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

async function probeCapabilities(e1: EnterpriseOne): Promise<JdeHealthCheckItem> {
  if (e1.client.capabilities === undefined) {
    return {
      id: 'capabilities',
      label: 'AIS Capabilities (/capabilities.ais)',
      status: 'warn',
      detail: 'Current transport does not expose /capabilities.ais (offline mock or legacy proxy).',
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
        status: 'warn',
        detail:
          'Discovery is unavailable on this transport; orchestrations must be entered manually.',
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
        label: 'Mode A Player Catalog UDOs',
        status: 'warn',
        detail: 'Could not verify Mode A catalog orchestrations without /discover.ais.',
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
        label: 'Mode A Player Catalog UDOs',
        status: 'pass',
        detail: 'All 4 Mode A catalog orchestrations are installed and authorized.',
      },
    }
  }
  return {
    missing,
    item: {
      id: 'catalog',
      label: 'Mode A Player Catalog UDOs',
      status: 'warn',
      detail: `Missing ${missing.length} Mode A object(s): ${missing.join(', ')}. See docs/jde-setup-kit/.`,
    },
  }
}

async function probeDataBrowse(e1: EnterpriseOne): Promise<JdeHealthCheckItem> {
  if (e1.client.callAISService === undefined) {
    return {
      id: 'databrowse',
      label: 'Zero-Orch DataBrowse & UDCs (F0005)',
      status: 'warn',
      detail: 'Direct AIS Data Service transport is unavailable on this connection.',
    }
  }
  try {
    const rows = await fetchUdcOptions(e1.client, '00', 'SS')
    return {
      id: 'databrowse',
      label: 'Zero-Orch DataBrowse & UDCs (F0005)',
      status: 'pass',
      detail: `Read-only DataBrowse active (${rows.length} UDC 00/SS entries returned).`,
    }
  } catch (caught: unknown) {
    return {
      id: 'databrowse',
      label: 'Zero-Orch DataBrowse & UDCs (F0005)',
      status: 'fail',
      detail: `DataBrowse / UDC probe failed: ${errorText(caught)}`,
    }
  }
}

async function probeMediaObjects(e1: EnterpriseOne): Promise<JdeHealthCheckItem> {
  if (e1.client.callAISService === undefined) {
    return {
      id: 'mediaObjects',
      label: 'Native Media Objects (F00165)',
      status: 'warn',
      detail: 'Direct AIS Media Object transport is unavailable on this connection.',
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
      detail: `Media Object probe returned an error (verify F00165 permissions): ${errorText(caught)}`,
    }
  }
}

function summarizeOverallStatus(checks: readonly JdeHealthCheckItem[]): JdeHealthReport['overall'] {
  if (checks.some((c) => c.status === 'fail')) {
    return 'blocked'
  }
  if (checks.some((c) => c.status === 'warn')) {
    return 'partial'
  }
  return 'ready'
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
