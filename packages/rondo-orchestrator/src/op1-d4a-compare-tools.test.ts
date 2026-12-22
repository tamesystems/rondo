import { expect, it } from 'vite-plus/test'

import * as studio from './core.ts'

const base = 'https://JAS.example.com:8443/jde/login?token=ais-token&password=secret#private'
const origin = 'https://jas.example.com:8443'
const shortcut = origin + '/jde/ShortcutLauncher?OID='
const destinations = {
  e1Home: origin + '/jde/E1Menu.maf',
  monitor: shortcut + 'P980060X_W980060XB',
  stateful: shortcut + 'P980080_W980080A',
  workflow: shortcut + 'P98860X_W98860XA',
  udoManagement: shortcut + 'P98220U_W98220UA',
  crossReference: shortcut + 'P952000_W952000A',
  whiteList: shortcut + 'P952000_W952000A',
} satisfies Record<studio.JasLaunchTarget, string>

function clientFor(genericInput: unknown, requests: string[]) {
  return studio.createStudioReadClient({
    session: {
      endpoint: 'https://ais.example.com/jderest',
      token: 'ais-token',
      username: 'JDE',
      environment: 'JDV920',
      role: '*ALL',
    },
    fetch: async (url, init) => {
      requests.push(`${init?.method} ${url}`)
      return Response.json({ genericInput })
    },
  })
}

it('rejects credentials, controls, malformed authorities and unknown JAS targets', () => {
  for (const url of [
    'https://user:pass@host/jde',
    'https://@host/jde',
    'https://[::1]@evil/jde',
    'https://[not-ipv6]/',
    'https://host:443:80',
    'https://host:0',
    'https://host:65536',
    'https://bad..host',
    'https://-bad.example',
    'https://999.0.0.1',
    'https://host\\other',
    'https:///jde',
    'javascript:alert(1)',
    'data:text/plain,hello',
    'file:///jde',
    'https://host/jde?token=x\u0000y',
    'https://host/jde#\u007f',
    'https://host/jde\n',
    '\thttps://host',
    '',
  ]) {
    expect(studio.buildJasLaunchUrl(url, 'monitor'), url).toBeUndefined()
  }
  for (const key of ['toString', '__proto__', 'monitor&token=x']) {
    expect(studio.buildJasLaunchUrl(base, key as studio.JasLaunchTarget)).toBeUndefined()
  }
  expect(studio.buildJasLaunchUrl('http://[::1]:8080?key=secret', 'e1Home')).toBe(
    'http://[::1]:8080/jde/E1Menu.maf',
  )
})

it('launches all seven native Tools destinations from a single secret-free JAS origin', async () => {
  const requests: string[] = []
  const client = clientFor(base, requests)
  for (const target of Object.keys(destinations) as studio.JasLaunchTarget[]) {
    expect(await client.getJasMonitorUrl(target)).toBe(destinations[target])
    expect(studio.buildJasLaunchUrl(base, target)).toBe(destinations[target])
  }
  expect(requests).toEqual(['POST https://ais.example.com/jderest/studio/getE1LaunchUrl'])
  for (const invalid of ['https://jas.example.com\n', 'https://u:p@host', null]) {
    expect(await clientFor(invalid, []).getJasMonitorUrl('monitor')).toBeUndefined()
  }
})

const live = { mode: 'live', e1LaunchBaseUrl: base } as const

it('lists the native Tools links and in-app Scheduler and Studio ZIP actions', () => {
  const menu = studio.buildToolsLauncherMenu(live)
  expect(menu.map(({ id, label, href }) => [id, label, href])).toEqual([
    ['e1Home', 'EnterpriseOne home', destinations.e1Home],
    ['monitor', 'Orchestrator Monitor', destinations.monitor],
    ['stateful', 'Stateful Orchestrations', destinations.stateful],
    ['workflow', 'Workflow Monitor', destinations.workflow],
    ['udoManagement', 'User Defined Object Management', destinations.udoManagement],
    ['crossReference', 'Cross Reference', destinations.crossReference],
    ['whiteList', 'White List', destinations.whiteList],
    ['scheduler', 'Scheduler', undefined],
    ['zipImport', 'Import Studio ZIP', undefined],
    ['zipExport', 'Export Studio ZIP', undefined],
  ])
  for (const item of menu) {
    expect(item.enabled).toBe(true)
    expect(item.unavailableReason).toBeUndefined()
  }
})

it('withholds every external link offline or without a safe JAS address', () => {
  for (const [input, reason] of [
    [{ ...live, mode: 'offline' }, 'Connect to a live EnterpriseOne environment.'],
    [{ mode: 'live' }, 'Studio did not provide a valid EnterpriseOne address.'],
    [
      { ...live, e1LaunchBaseUrl: 'https://user:secret@jas' },
      'Studio did not provide a valid EnterpriseOne address.',
    ],
  ] as const) {
    const menu = studio.buildToolsLauncherMenu(input)
    for (const item of menu.filter(({ id }) => Object.hasOwn(destinations, id))) {
      expect(item.enabled).toBe(false)
      expect(item.href).toBeUndefined()
      expect(item.unavailableReason).toBe(reason)
    }
    expect(menu.filter((item) => item.enabled).map((item) => item.id)).toEqual([
      'scheduler',
      'zipImport',
      'zipExport',
    ])
  }
})

it('gates workflow, stateful and scheduler independently by advertised capabilities', () => {
  for (const capabilities of [[], ['WORKFLOW'], ['stateful', 'scheduler'], ['noWorkflow']]) {
    const menu = studio.buildToolsLauncherMenu({ ...live, capabilities })
    const missing = ['stateful', 'workflow', 'scheduler'].filter(
      (id) => !capabilities.some((value) => value.toLowerCase() === id),
    )
    const disabled = menu.filter((item) => !item.enabled)
    expect(disabled.map((item) => item.id)).toEqual(missing)
    for (const item of disabled) {
      expect(item.href).toBeUndefined()
      expect(item.unavailableReason).toBe('This server does not support this tool.')
    }
    for (const item of menu) {
      if (item.enabled && (item.id === 'workflow' || item.id === 'stateful')) {
        expect(item.href).toBe(destinations[item.id])
      }
    }
  }
})

const endpoints = {
  sourceMode: 'live',
  sourceEndpoint: 'https://DV.example.com:443/jderest/',
  sourceEnvironment: ' JDV920 ',
  targetSource: 'live-ais',
  targetEndpoint: 'https://py.example.com/',
  targetEnvironment: 'JPY920',
} as const

it('requires explicit source and target connections and rejects fake live comparisons', () => {
  for (const key of Object.keys(endpoints)) {
    const input = { ...endpoints, [key]: undefined }
    expect(studio.validateLiveCompareEndpoints(input).ok, key).toBe(false)
  }
  for (const patch of [
    { sourceEndpoint: ' ' },
    { sourceEnvironment: '' },
    { sourceEnvironment: 'JDV920\nJPD920' },
    { targetEnvironment: ' ' },
    { targetEndpoint: '' },
    { sourceEndpoint: 'offline://studio-sandbox' },
    { targetEndpoint: 'https://u:secret@py.example.com' },
    { targetEndpoint: 'https://py.example.com?token=secret' },
    { targetSource: 'offline-sample' },
    { targetSource: 'snapshot', targetEndpoint: '' },
  ] as const) {
    const result = studio.validateLiveCompareEndpoints({ ...endpoints, ...patch })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toMatch(/^[^\r\n]+$/)
      expect(result.reason).not.toContain('secret')
    }
  }
})

it('rejects normalized self-comparisons and identifies both sides of a distinct live comparison', () => {
  const same = {
    ...endpoints,
    targetEndpoint: 'https://dv.example.com',
    targetEnvironment: 'jdv920',
  }
  expect(studio.validateLiveCompareEndpoints(same)).toEqual({
    ok: false,
    reason: 'Choose a different target server or environment.',
  })
  expect(
    studio.validateLiveCompareEndpoints({
      ...same,
      sourceEndpoint: 'https://[::1]/gateway/JDERest',
      targetEndpoint: 'https://[0:0:0:0:0:0:0:1]:443/gateway/',
    }).ok,
  ).toBe(false)
  expect(
    studio.validateLiveCompareEndpoints({
      ...same,
      sourceEndpoint: 'https://dv.example.com/gateway-a/jderest',
      targetEndpoint: 'https://dv.example.com/gateway-b',
    }).ok,
  ).toBe(true)
  expect(studio.validateLiveCompareEndpoints({ ...same, targetEnvironment: 'JPY920' })).toEqual({
    ok: true,
    provenance: 'live-ais',
    sourceSummary: 'JDV920 · https://dv.example.com',
    targetSummary: 'JPY920 · https://dv.example.com',
  })
  expect(
    studio.validateLiveCompareEndpoints({ ...endpoints, targetEnvironment: 'JDV920' }),
  ).toEqual({
    ok: true,
    provenance: 'live-ais',
    sourceSummary: 'JDV920 · https://dv.example.com',
    targetSummary: 'JDV920 · https://py.example.com',
  })
})

it('requires a matching snapshot bundle and keeps explicit offline samples labeled', () => {
  const targetEndpoint = studio.createSnapshotTargetEnvClient({
    environment: 'JPY920',
    objects: {},
  })
  const input = { ...endpoints, targetSource: 'snapshot', targetEndpoint } as const
  expect(studio.validateLiveCompareEndpoints(input)).toEqual({
    ok: true,
    provenance: 'snapshot',
    sourceSummary: 'JDV920 · https://dv.example.com',
    targetSummary: 'JPY920 · Snapshot',
  })
  expect(studio.validateLiveCompareEndpoints({ ...input, targetEnvironment: 'JPD920' }).ok).toBe(
    false,
  )
  expect(studio.validateLiveCompareEndpoints({ ...endpoints, targetSource: 'snapshot' }).ok).toBe(
    false,
  )
  const offline = studio.createOfflineStudioClient()
  expect(
    studio.validateLiveCompareEndpoints({
      ...endpoints,
      sourceMode: 'offline',
      sourceEndpoint: offline.endpoint,
      targetSource: 'offline-sample',
      targetEndpoint: offline.endpoint,
    }),
  ).toEqual({
    ok: true,
    provenance: 'offline-sample',
    sourceSummary: 'JDV920 · Offline sample',
    targetSummary: 'JPY920 · Offline sample',
  })
})
