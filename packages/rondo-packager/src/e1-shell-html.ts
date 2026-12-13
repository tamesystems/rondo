import { renderE1ShellHtml } from '@tamesystems/jde-classic-page/testing'

// Interactive stand-in EnterpriseOne JAS shell HTML generator for local testing of Rondo Classic
// Pages. Delegates shell rendering to `@tamesystems/jde-classic-page/testing` while injecting
// Rondo's built-in demo orchestration and AIS service fixtures as defaults.

export interface InteractiveShellOptions {
  readonly page: string
  readonly pagePath: string
  readonly userId?: string
  readonly environment?: string
  readonly fixturesJson?: string
}

function browseFixture(
  form: string,
  rowset: readonly Readonly<Record<string, string>>[],
): Readonly<Record<string, unknown>> {
  return { ServiceRequest1: { [form]: { data: { gridData: { rowset } } } } }
}

/** Default Rondo demo orchestrations and AIS service fixtures exposed in the local E1 Shell. */
export const RONDO_E1_SHELL_DEFAULT_FIXTURES: Readonly<Record<string, unknown>> = {
  E1STACKS_ORCH_USERROLES: browseFixture('fs_DATABROWSE_V95921', [{ F95921_FRROLE: 'DEMOROLE1' }]),
  DEMO_ORCH_HELD_ORDERS_GET: browseFixture('fs_DATABROWSE_F4201', [
    {
      F4201_DOCO: '240118',
      F4201_DCTO: 'SO',
      F4201_AN8: '4242',
      F4201_MCU: '00030',
      F4201_HOLD: 'C1',
      F4201_OTOT: '14850.00',
    },
    {
      F4201_DOCO: '240145',
      F4201_DCTO: 'SO',
      F4201_AN8: '5180',
      F4201_MCU: '00030',
      F4201_HOLD: 'M1',
      F4201_OTOT: '8420.50',
    },
  ]),
  DEMO_ORCH_RELEASE_HOLD: {
    jde__status: 'SUCCESS',
    jde__simpleMessage: 'Sales order hold released in EnterpriseOne.',
  },
  '/discover.ais': {
    orchestrations: [
      {
        name: 'DEMO_ORCH_HELD_ORDERS_GET',
        udoGroup: 'SALES_OPS',
        description:
          'Returns open sales orders currently on credit or margin hold for a branch plant.',
        inputFormat: 'JDE Standard',
        inputs: [
          { name: 'Branch_Plant', type: 'String', required: true },
          { name: 'Hold_Code', type: 'String', required: false },
        ],
        outputs: [{ name: 'fs_DATABROWSE_F4201', type: 'Array' }],
      },
      {
        name: 'DEMO_ORCH_RELEASE_HOLD',
        udoGroup: 'SALES_OPS',
        description:
          'Releases a credit or margin hold on a single sales order and records a reason code.',
        inputFormat: 'JDE Standard',
        containsContinueOnError: true,
        inputs: [
          { name: 'Order_Number', type: 'String', required: true },
          { name: 'Order_Type', type: 'String', required: true },
          { name: 'Release_Reason', type: 'String', required: true },
        ],
        outputs: [{ name: 'jde__status', type: 'String' }],
      },
      {
        name: 'DEMO_ORCH_ADDRESSBOOKUPDATE',
        udoGroup: 'MASTER_DATA',
        description: 'Updates an Address Book alpha name.',
        inputFormat: 'JDE Standard',
        inputs: [
          { name: 'Address_Number', type: 'String', required: true },
          { name: 'Name', type: 'String', required: true },
        ],
      },
    ],
  },
  '/dataservice.ais': { fs_DATABROWSE_F4201: { data: { gridData: { rowset: [] } } } },
  '/v2/dataservice': { fs_DATABROWSE_F4201: { data: { gridData: { rowset: [] } } } },
  '/jargonservice.ais': {
    requestedItems: [
      { szDict: 'DOCO', colTitle: 'Order Number' },
      { szDict: 'OTOT', colTitle: 'Order Total' },
    ],
  },
  '/jargon.ais': {
    requestedItems: [
      { szDict: 'DOCO', colTitle: 'Order Number' },
      { szDict: 'OTOT', colTitle: 'Order Total' },
    ],
  },
  '/watchlist.ais': {
    rowcount: { records: 12 },
    warningThreshold: 5,
    criticalThreshold: 10,
    name: 'Held Orders',
  },
  '/widget/discover.ais': {
    widgets: [{ id: 'WGT_OPEN_SO', name: 'Open Sales Orders', type: 'BADGE' }],
  },
  '/widget.ais': { value: 42 },
}

function mergeFixturesJson(fixturesJson: string | undefined): string {
  if (fixturesJson === undefined) {
    return JSON.stringify(RONDO_E1_SHELL_DEFAULT_FIXTURES)
  }
  const parsed: unknown = JSON.parse(fixturesJson)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return fixturesJson
  }
  return JSON.stringify({
    ...RONDO_E1_SHELL_DEFAULT_FIXTURES,
    ...(parsed as Readonly<Record<string, unknown>>),
  })
}

/** Renders the local interactive EnterpriseOne shell page that iframes a built Classic Page. */
export function renderInteractiveE1Shell(options: InteractiveShellOptions): string {
  return renderE1ShellHtml({
    page: options.page,
    pagePath: options.pagePath,
    userId: options.userId,
    environment: options.environment,
    fixturesJson: mergeFixturesJson(options.fixturesJson),
  })
}
