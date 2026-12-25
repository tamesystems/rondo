// Provenance registry for every fake behaviour in the strict in-process E2E World.
// Each behaviour is either `documented`, `assumed`, or `recorded:<fixture path>`.

export type WorldProvenance = 'documented' | 'assumed' | `recorded:${string}`

export interface WorldBehaviorProvenance {
  readonly id: string
  readonly provenance: WorldProvenance
  readonly description: string
}

export const WORLD_BEHAVIORS = {
  'strictness.unknown-request': {
    id: 'strictness.unknown-request',
    provenance: 'documented',
    description:
      'Any request outside the declared AIS/JAS/static surface is rejected and recorded as a test failure.',
  },
  'jas.host-shell': {
    id: 'jas.host-shell',
    provenance: 'documented',
    description:
      'Same-origin JAS shell page embeds the built Classic Page in an iframe and exposes top.AISProxy / top.callAISService / identity getters.',
  },
  'jas.identity': {
    id: 'jas.identity',
    provenance: 'documented',
    description:
      'JAS host identity getters (getUserId, getUserInfo, getEnvironment, getLoginRole/getRole, CHP_SP) follow the shapes consumed by @tamesystems/jde-jas.',
  },
  'jas.trust-config': {
    id: 'jas.trust-config',
    provenance: 'documented',
    description:
      'Deployment-time trust-manifest.js is served beside the Classic Page and its script tag is injected into home.html before module boot, matching docs/jde-setup-kit/README.md; the Player reads globalThis.__RONDO_TRUST_MANIFEST_JSON__ via readStackTrustManifestGlobal.',
  },
  'jas.static-dist': {
    id: 'jas.static-dist',
    provenance: 'documented',
    description:
      'Built Classic Page artifacts are served unchanged under /jde/e1pages/<page>/home.html.',
  },
  'ais.token.request': {
    id: 'ais.token.request',
    provenance: 'recorded:fixtures/jde/stacks--ais-tokenrequest-live--ordinary--success.json',
    description:
      'AIS v2 POST /jderest/v2/tokenrequest returns the recorded Tools 9.2.26.2 token session envelope parsed by @tamesystems/jde-ais createAisTokenAuthClient.',
  },
  'ais.capabilities': {
    id: 'ais.capabilities',
    provenance: 'recorded:fixtures/jde/stacks--ais-defaultconfig-live--ordinary--success.json',
    description:
      'AIS v2 POST /jderest/v2/defaultconfig returns the recorded Tools 9.2.26.2 capabilities payload parsed by @tamesystems/jde-ais parseCapabilitiesResponse.',
  },
  'ais.discover': {
    id: 'ais.discover',
    provenance: 'recorded:fixtures/jde/stacks--ais-discover-live--ordinary--success.json',
    description:
      'AIS POST /jderest/discover returns the recorded Tools 9.2.26.2 orchestrations[] shape extended with the Mode A catalog orchestrations, parsed by parseDiscoverResponse.',
  },
  'ais.media.gettext': {
    id: 'ais.media.gettext',
    provenance: 'recorded:fixtures/jde/stacks--ais-media-gettext-live--ordinary--success.json',
    description:
      'AIS v2 POST /jderest/v2/file/gettext.ais returns the recorded { text, isRTF } shape for an F00165 plain-text Media Object key.',
  },
  'ais.media.addtext': {
    id: 'ais.media.addtext',
    provenance: 'recorded:fixtures/jde/stacks--ais-media-addtext-live--ordinary--success.json',
    description:
      'AIS v2 POST /jderest/v2/file/addtext.ais appends an F00165 text item and returns the recorded { addTextStatus: "Success", sequence } shape classified by @tamesystems/jde-wire.',
  },
  'ais.media.list': {
    id: 'ais.media.list',
    provenance: 'recorded:fixtures/jde/stacks--ais-media-list-live--ordinary--success.json',
    description:
      'AIS v2 POST /jderest/v2/file/list.ais returns the recorded { mediaObjects[] } item shape for the requested F00165 key.',
  },
  'ais.mutation-ack': {
    id: 'ais.mutation-ack',
    provenance: 'recorded:fixtures/jde/stacks-p4113-transfer-success.json',
    description:
      'Mutation success envelope { jde__status: "SUCCESS" } matches the recorded success fixture subset.',
  },
  'catalog.orch.userroles': {
    id: 'catalog.orch.userroles',
    provenance: 'documented',
    description:
      'E1STACKS_ORCH_USERROLES returns ServiceRequest1.fs_DATABROWSE_V95921.data.gridData.rowset per docs/jde-setup-kit/CATALOG_ORCHESTRATIONS.md.',
  },
  'catalog.orch.stacklist': {
    id: 'catalog.orch.stacklist',
    provenance: 'documented',
    description:
      'E1STACKS_ORCH_STACKLIST returns published F55STACKS rows for the requested role in ServiceRequest1.fs_DATABROWSE_F55STACKS.data.gridData.rowset.',
  },
  'catalog.orch.getspec': {
    id: 'catalog.orch.getspec',
    provenance: 'documented',
    description:
      'E1STACKS_ORCH_GETSPEC reads GT55STACKS Media Object text by NAME and returns { text } without inspecting or signing the envelope.',
  },
  'catalog.orch.publish': {
    id: 'catalog.orch.publish',
    provenance: 'documented',
    description:
      'E1STACKS_ORCH_PUBLISH stores SPEC_JSON under versioned and active GT55STACKS keys, upserts the F55STACKS row, and commits accept/commit/reply events.',
  },
  'catalog.orch.rollback': {
    id: 'catalog.orch.rollback',
    provenance: 'documented',
    description:
      'E1STACKS_ORCH_ROLLBACK verifies the archived GT55STACKS version exists, restores the active GT55STACKS key and F55STACKS pointer, and commits accept/commit/reply events.',
  },
  'demo.mutation.f4211-add-line': {
    id: 'demo.mutation.f4211-add-line',
    provenance: 'assumed',
    description:
      'ORCH_F4211_ADD_LINE appends a sales order detail row to in-memory F4211 World state and returns the recorded { jde__status: "SUCCESS" } mutation acknowledgement.',
  },
  'demo.query.f4211-lines': {
    id: 'demo.query.f4211-lines',
    provenance: 'assumed',
    description:
      'ORCH_F4211_GET_LINES returns matching rows from in-memory F4211 World state in standard fs_DATABROWSE_F4211 shape.',
  },
  'fault.drop-reply-after-commit': {
    id: 'fault.drop-reply-after-commit',
    provenance: 'documented',
    description:
      'Fault window that commits the requested state write on the server and then destroys the HTTP socket before any reply bytes reach the client.',
  },
  'fault.drop-before-route': {
    id: 'fault.drop-before-route',
    provenance: 'documented',
    description:
      'Fault window that destroys the HTTP socket before routing or committing any server state.',
  },
  'fault.http-status': {
    id: 'fault.http-status',
    provenance: 'documented',
    description:
      'Fault window that short-circuits a request with a declared HTTP status (for example HTTP 444 session expiry) before execution.',
  },
  'fault.barrier-hold': {
    id: 'fault.barrier-hold',
    provenance: 'documented',
    description:
      'Deterministic barrier window that holds an accepted HTTP request in flight until the test releases or drops it.',
  },
  'studio.version': {
    id: 'studio.version',
    provenance: 'recorded:fixtures/jde/orchestrator--studio-version-live--ordinary--success.json',
    description:
      'Orchestrator Studio POST /jderest/studio/getStudioVersion returns the recorded Tools 9.2.26.2 version payload.',
  },
  'studio.action-security': {
    id: 'studio.action-security',
    provenance:
      'recorded:fixtures/jde/orchestrator--studio-action-security-orch-live--ordinary--success.json',
    description:
      'Orchestrator Studio POST /jderest/studio/udo/getActionSecurity/* returns the recorded UDO action security shape.',
  },
  'studio.tree-list': {
    id: 'studio.tree-list',
    provenance:
      'recorded:fixtures/jde/orchestrator--studio-tree-list-orch-live--ordinary--unknown.json',
    description:
      'Orchestrator Studio POST /jderest/studio/udo/getTreeList/* and getTreeListForSubType/* return the recorded Tools 9.2.26.2 grouped UDO catalog tree shape.',
  },
  'studio.single-udo': {
    id: 'studio.single-udo',
    provenance:
      'recorded:fixtures/jde/orchestrator--studio-single-udo-orch-live--ordinary--success.json',
    description:
      'Orchestrator Studio POST /jderest/studio/udo/getSingle/* and readSingle/* return the recorded Tools 9.2.26.2 UDO envelope and family metaData shape.',
  },
  'studio.dependencies': {
    id: 'studio.dependencies',
    provenance:
      'recorded:fixtures/jde/orchestrator--studio-dependencies-sreq-live--ordinary--success.json',
    description:
      'Orchestrator Studio POST /jderest/studio/udo/dependencies/* returns the recorded Tools 9.2.26.2 { dependencies[] } reverse usedBy shape.',
  },
  'studio.scheduler': {
    id: 'studio.scheduler',
    provenance:
      'recorded:fixtures/jde/orchestrator--studio-scheduler-data-live--ordinary--success.json',
    description:
      'Orchestrator Studio POST /jderest/studio/scheduler/getSchedulerData returns the recorded Tools 9.2.26.2 nested scheduler.isStarted and services[].autoStartJob payload.',
  },
  'studio.available-outputs': {
    id: 'studio.available-outputs',
    provenance:
      'recorded:fixtures/jde/orchestrator--studio-available-outputs-live--ordinary--success.json',
    description:
      'Orchestrator Studio POST /jderest/studio/orchestrator/getAvailableOutputs validates { genericInput } JSON string and returns the recorded { array: [{ attr, children }] } output tree.',
  },
  'studio.udo.save': {
    id: 'studio.udo.save',
    provenance: 'recorded:fixtures/jde/orchestrator--studio-save-orch-live--ordinary--success.json',
    description:
      'Orchestrator Studio POST /jderest/studio/udo/save/* and delete/* return the recorded save envelope and stamp server-side omwObjectName, studioVersion, productCode, and updateTime.',
  },
  'studio.e1-launch-url': {
    id: 'studio.e1-launch-url',
    provenance:
      'recorded:fixtures/jde/orchestrator--studio-e1-launch-url-live--ordinary--success.json',
    description:
      'Orchestrator Studio POST /jderest/studio/getE1LaunchUrl returns the recorded { genericInput } E1Menu launch base URL payload.',
  },
  'studio.categories': {
    id: 'studio.categories',
    provenance:
      'recorded:fixtures/jde/orchestrator--studio-categories-orch-live--ordinary--success.json',
    description:
      'Orchestrator Studio POST /jderest/studio/udo/getcategories/* returns the recorded { available, categories[], canAddCategories } payload.',
  },
  'studio.notes': {
    id: 'studio.notes',
    provenance:
      'recorded:fixtures/jde/orchestrator--studio-notes-orch-live--ordinary--unknown.json',
    description:
      'Orchestrator Studio POST /jderest/studio/udo/getnotes/* returns the recorded Tools 9.2.26.2 null/empty notes response.',
  },
  'studio.open-api-catalog': {
    id: 'studio.open-api-catalog',
    provenance:
      'recorded:fixtures/jde/orchestrator--studio-open-api-catalog-live--ordinary--success.json',
    description:
      'AIS GET /jderest/v3/open-api-catalog3 returns the recorded Tools 9.2.26.2 OpenAPI 3 operation catalog.',
  },
  'studio.udo.export-zip': {
    id: 'studio.udo.export-zip',
    provenance: 'documented',
    description:
      'Orchestrator Studio POST /jderest/studio/importexport/export/{true|false} returns 200 application/octet-stream PKZIP archive (live-verified on Tools 9.2.26.2).',
  },
  'demo.query.customer-lookup': {
    id: 'demo.query.customer-lookup',
    provenance: 'assumed',
    description:
      'Read-only ORCH_CustomerLookup execution returning deterministic Address Book customer details.',
  },
  'ais.dataservice.f0005': {
    id: 'ais.dataservice.f0005',
    provenance: 'recorded:fixtures/jde/stacks--ais-databrowse-f0005-live--ordinary--success.json',
    description:
      'AIS v2 Data Service BROWSE for F0005 returns the recorded JDE UDC response fixture.',
  },
  'ais.dataservice.f3711': {
    id: 'ais.dataservice.f3711',
    provenance: 'recorded:fixtures/jde/stacks--ais-databrowse-f3711-live--ordinary--success.json',
    description:
      'AIS v2 Data Service BROWSE for F3711 returns the recorded JDE quality test results response fixture.',
  },
  'ais.dataservice.f4211': {
    id: 'ais.dataservice.f4211',
    provenance: 'recorded:fixtures/jde/stacks--ais-databrowse-f4211-live--ordinary--success.json',
    description:
      'AIS v2 Data Service BROWSE for F4211 returns the recorded JDE sales order detail response fixture when no in-memory F4211 mutations exist.',
  },
  'demo.query.template-read': {
    id: 'demo.query.template-read',
    provenance: 'assumed',
    description:
      'Template read-only load orchestrations (DEMO_ORCH_HELD_ORDERS_GET, ORCH_GET_AP_EXCEPTIONS, ORCH_GET_CYCLE_COUNT_VARIANCES) return empty recorded-shape grids.',
  },
  'ais.dataservice.f4108': {
    id: 'ais.dataservice.f4108',
    provenance: 'recorded:fixtures/jde/stacks--ais-databrowse-f4108-live--ordinary--success.json',
    description:
      'AIS v2 Data Service BROWSE for F4108 returns the recorded JDE lot master response fixture.',
  },
  'demo.query.stock-lookup': {
    id: 'demo.query.stock-lookup',
    provenance: 'recorded:fixtures/jde/stacks-f41021-databrowse-success.json',
    description:
      'ORCH_STOCK_LOOKUP returns the exact recorded F41021 DataBrowse success response from the fixture file.',
  },
  'world.state-store': {
    id: 'world.state-store',
    provenance: 'assumed',
    description:
      'In-memory F00165 Media Object and F55STACKS catalog state read back through the public World state API.',
  },
} as const satisfies Readonly<Record<string, WorldBehaviorProvenance>>

export type WorldBehaviorId = keyof typeof WORLD_BEHAVIORS

export function behaviorProvenance(id: WorldBehaviorId): WorldBehaviorProvenance {
  return WORLD_BEHAVIORS[id]
}

export function listWorldBehaviors(): readonly WorldBehaviorProvenance[] {
  return Object.values(WORLD_BEHAVIORS)
}
