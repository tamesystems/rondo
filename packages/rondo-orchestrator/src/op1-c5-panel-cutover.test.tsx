// @vitest-environment happy-dom
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender } from '@tamesystems/rondo-ui'

import {
  ComponentEditorPanel,
  type ComponentEditorPanelProps,
  type EditableComponentCodecDocument,
} from './ComponentEditorPanel.tsx'
import { applyWirePatches, parseComponentDocument, type WirePatch } from './component-codecs.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioReadClient, StudioSingleUdoResponse } from './studio-client.ts'
import type { StudioComponentId, StudioUdoType, UdoCatalogItem } from './udo-catalog.ts'
import {
  currentWireSnapshot,
  isEditableComponentFamily,
  openWorkbenchDoc,
  outgoingWireDiffs,
  pushWorkbenchPatches,
  redoWorkbenchDoc,
  undoWorkbenchDoc,
  viewEditableComponentDraft,
  type ComponentWorkbenchDoc,
} from './workbench-doc.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

type Op1cFamily =
  | 'report'
  | 'attachment_request'
  | 'watchlist_request'
  | 'schedule'
  | 'cross_reference'
  | 'whitelist'

const OP1C_FAMILIES: readonly Op1cFamily[] = [
  'report',
  'attachment_request',
  'watchlist_request',
  'schedule',
  'cross_reference',
  'whitelist',
]

const P2_READ_ONLY_FAMILIES: readonly StudioComponentId[] = ['jet_development']

function nativeReportSnapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_RunR42565',
    omwObjectName: 'SREQ_27JDE',
    shortDesc: 'Print invoice report',
    vendorRootTag: 'keep-report-root',
    serviceRequestSteps: [
      {
        type: 'launchUBERequest',
        downloadImmediately: false,
        launchUBERequest: {
          reportName: 'R42565',
          reportVersion: 'XJDE0001',
          fireAndForget: true,
          jdeLog: false,
          riValues: [{ id: '1', value: '1001' }],
          printOptions: { numberCopies: 1, printImmediate: false },
          biReportLanguages: ['E'],
          vendorUbeTag: 'keep-ube',
        },
      },
    ],
  }
}

function sample51AttachmentSnapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_BlobInsert51',
    omwObjectName: 'SREQ_51JDE',
    shortDesc: 'Insert invoice PDF into table',
    vendorRootTag: 'keep-att-root',
    serviceRequestSteps: [
      {
        type: 'attachments',
        appendOnNewLine: false,
        blobTable: true,
        htmlText: false,
        richText: false,
        blobTableDetails: {
          tableName: 'F55BLOB',
          targetType: 'table',
          blobColumnAlias: 'BLOBDATA',
          crudOp: 'INSERT',
          fileName: '${InvoiceFile}',
          removeFile: false,
          statusVariable: 'InsertStatus',
          numRowsChangedVariable: 'RowsInserted',
          blobTableFields: [{ ddAlias: 'DOCO', type: 'Numeric', value: '${OrderNo}' }],
          vendorBlobTag: 'keep-blob',
        },
      },
    ],
  }
}

function moAttachmentSnapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_MoList',
    omwObjectName: 'SREQ_MO1',
    shortDesc: 'List record attachments',
    vendorMoTag: 'keep-mo-root',
    serviceRequestSteps: [
      {
        type: 'attachments',
        gtStructureName: 'GT4211A',
        action: 'list',
        moKeys: [{ name: 'DOCO', value: '1001' }],
        appendOnNewLine: false,
        htmlText: false,
        richText: false,
        keepTempFiles: false,
        overwriteFile: false,
      },
    ],
  }
}

function nativeWatchlistSnapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_OpenOrdersWL',
    omwObjectName: 'SREQ_WL1',
    serviceRequestSteps: [
      {
        type: 'watchlistRequest',
        watchlistRequest: {
          watchlistObjectName: 'WL_OPEN_ORDERS',
          forceUpdate: true,
          outputs: [{ id: 'count', name: 'OpenCount' }],
          vendorWlTag: 'keep-wl',
        },
      },
    ],
  }
}

function nativeIntervalScheduleSnapshot(): Record<string, unknown> {
  return {
    name: 'SCH_Every15Min',
    omwObjectName: 'SCH_15M',
    interval: 15,
    intervalType: 'Minutes',
    intervalMinutes: 15,
    cronString: '',
    vendorScheduleFlag: 'keep-schedule',
  }
}

function nativeCronScheduleSnapshot(): Record<string, unknown> {
  return {
    name: 'SCH_Weekdays',
    omwObjectName: 'SCH_WKDAY',
    cronEnabled: true,
    cronString: '0 2 * * 1-5',
    vendorCronTag: 'keep-cron',
  }
}

function nativeCrossReferenceSnapshot(): Record<string, unknown> {
  return {
    name: 'XREF_ItemMap',
    omwObjectName: 'XREF_1',
    objectType: 'ITEM',
    outbound: false,
    thirdPartyAppId: 'WMS',
    inputKeys: ['EXT_SKU'],
    outputKeys: ['JDE_LITM'],
    productCode: '41',
    vendorCustomFlag: 'keep-xref',
  }
}

function nativeWhiteListSnapshot(): Record<string, unknown> {
  return {
    name: 'WLST_AllowedPlants',
    omwObjectName: 'WLST_1',
    objectType: 'MCU',
    inputKeys: ['BranchPlant'],
    productCode: '41',
    vendorExtraSetting: 'keep-wlst',
  }
}

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []

function mount(node: RemixNode): {
  container: HTMLElement
  settle: (ms?: number) => Promise<void>
} {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  root.flush()
  mounted.push({ root, container })
  return {
    container,
    settle: async (ms = 40) => {
      await new Promise((r) => setTimeout(r, ms))
      root.flush()
    },
  }
}

function findButton(container: ParentNode, label: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
  )
}

async function expandKeptAsSaved(
  container: ParentNode,
  settle: (ms?: number) => Promise<void>,
): Promise<{ readonly section: HTMLElement; readonly rawPaths: string }> {
  const section = container.querySelector<HTMLElement>(
    '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
  )
  expect(section).not.toBeNull()
  const showBtn = section!.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')
  expect(showBtn).not.toBeNull()
  showBtn!.click()
  await settle()
  const rawPaths = Array.from(section!.querySelectorAll<HTMLElement>('[title]'))
    .map((el) => el.getAttribute('title') ?? '')
    .join(', ')
  return { section: section!, rawPaths }
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

function parseOp1cDoc(
  family: Op1cFamily,
  snapshot: Readonly<Record<string, unknown>>,
  fallbackName: string,
): EditableComponentCodecDocument {
  const parsed = parseComponentDocument(family, snapshot, fallbackName)
  if (parsed.kind !== family) {
    throw new Error(`Expected ${family} document, got ${parsed.kind}`)
  }
  return parsed as EditableComponentCodecDocument
}

function makeSingle(
  omwObjectName: string,
  udoType: StudioUdoType,
  metaData: Record<string, unknown>,
  udoSubtype?: string,
): StudioSingleUdoResponse {
  return {
    omwObjectName,
    name: typeof metaData['name'] === 'string' ? metaData['name'] : omwObjectName,
    description: typeof metaData['shortDesc'] === 'string' ? metaData['shortDesc'] : '',
    udoType,
    udoSubtype,
    productCode: '41',
    lifecycle: 'shared',
    metaData,
    rawEnvelope: metaData,
  }
}

interface PanelHarnessProps {
  readonly family: Op1cFamily
  readonly initial: Record<string, unknown>
  readonly studioClient: StudioReadClient
  readonly mode: 'patchWire' | 'fallbackOnChange'
  readonly readOnly?: boolean | undefined
  readonly environment?: string | undefined
  readonly onSearchComponents?:
    | ((family: StudioComponentId, query: string) => Promise<readonly UdoCatalogItem[]>)
    | undefined
  readonly onPatches?: ((patches: readonly WirePatch[]) => void) | undefined
  readonly onDocChange?: ((next: EditableComponentCodecDocument) => void) | undefined
}

function PanelHarness(handle: Handle<PanelHarnessProps>) {
  const initialName = handle.props.initial['name']
  let doc: EditableComponentCodecDocument = parseOp1cDoc(
    handle.props.family,
    handle.props.initial,
    typeof initialName === 'string' ? initialName : 'TEST_COMPONENT',
  )
  return () => {
    const p = handle.props
    const props: ComponentEditorPanelProps = {
      doc,
      studioClient: p.studioClient,
      environment: p.environment ?? 'JDV920',
      readOnly: p.readOnly,
      onSearchComponents: p.onSearchComponents,
      onChange: (next) => {
        doc = next
        p.onDocChange?.(next)
        requestRender(handle)
      },
      ...(p.mode === 'patchWire'
        ? {
            onPatchWire: (patches) => {
              p.onPatches?.(patches)
              doc = parseOp1cDoc(p.family, applyWirePatches(doc.rawSnapshot, patches), doc.name)
              requestRender(handle)
            },
          }
        : {}),
      captureEditTicket: () => ({
        sessionId: 1,
        docLoadId: 1,
        family: p.family,
        omwObjectName: doc.name,
        revision: 0,
      }),
      isEditTicketCurrent: () => true,
      commitComponentEditWithTicket: () => 'applied',
    }
    return <ComponentEditorPanel {...props} />
  }
}

describe('op1-c5-panel-cutover', () => {
  const originalInnerWidth = window.innerWidth

  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true, writable: true })
  })

  afterEach(() => {
    for (const { root, container } of mounted.splice(0)) {
      root.dispose()
      container.remove()
    }
    vi.restoreAllMocks()
    Object.defineProperty(window, 'innerWidth', {
      value: originalInnerWidth,
      configurable: true,
      writable: true,
    })
    document.body.replaceChildren()
    globalThis.localStorage?.clear()
  })

  it('AT1: promotes all 6 OP1-C families to EditableComponentFamily with full WorkbenchDoc round-trip, undo/redo, and zero shadow keys while keeping P2 families read-only', () => {
    for (const family of OP1C_FAMILIES) {
      expect(isEditableComponentFamily(family), `${family} should be editable`).toBe(true)
    }
    for (const family of P2_READ_ONLY_FAMILIES) {
      expect(isEditableComponentFamily(family), `${family} should remain read-only`).toBe(false)
    }

    const cases: readonly {
      readonly family: Op1cFamily
      readonly udoType: StudioUdoType
      readonly udoSubtype?: string
      readonly metaData: Record<string, unknown>
      readonly patch: WirePatch
      readonly expectedDiffPath: string
      readonly forbiddenRootKeys: readonly string[]
    }[] = [
      {
        family: 'report',
        udoType: 'SREQ',
        udoSubtype: 'REPORT',
        metaData: nativeReportSnapshot(),
        patch: {
          op: 'set',
          path: ['serviceRequestSteps', 0, 'launchUBERequest', 'reportVersion'],
          value: 'XJDE0002',
        },
        expectedDiffPath: 'serviceRequestSteps[0].launchUBERequest.reportVersion',
        forbiddenRootKeys: ['reportName', 'reportVersion', 'fireAndForget'],
      },
      {
        family: 'attachment_request',
        udoType: 'SREQ',
        udoSubtype: 'ATTACHMENTS',
        metaData: sample51AttachmentSnapshot(),
        patch: {
          op: 'set',
          path: ['serviceRequestSteps', 0, 'blobTableDetails', 'crudOp'],
          value: 'DELETE',
        },
        expectedDiffPath: 'serviceRequestSteps[0].blobTableDetails.crudOp',
        forbiddenRootKeys: ['blobTableName', 'blobCrudOp', 'blobColumnAlias', 'isBlobTable'],
      },
      {
        family: 'watchlist_request',
        udoType: 'SREQ',
        udoSubtype: 'WATCHLISTS',
        metaData: nativeWatchlistSnapshot(),
        patch: {
          op: 'set',
          path: ['serviceRequestSteps', 0, 'watchlistRequest', 'forceUpdate'],
          value: false,
        },
        expectedDiffPath: 'serviceRequestSteps[0].watchlistRequest.forceUpdate',
        forbiddenRootKeys: ['watchlistObjectName', 'watchlistId', 'forceUpdate'],
      },
      {
        family: 'schedule',
        udoType: 'SCHEDULE',
        metaData: nativeIntervalScheduleSnapshot(),
        patch: { op: 'set', path: ['interval'], value: 30 },
        expectedDiffPath: 'interval',
        forbiddenRootKeys: ['scheduleName', 'cronExpression'],
      },
      {
        family: 'cross_reference',
        udoType: 'XREF',
        metaData: nativeCrossReferenceSnapshot(),
        patch: { op: 'set', path: ['objectType'], value: 'ADDR' },
        expectedDiffPath: 'objectType',
        forbiddenRootKeys: ['crossReferenceType', 'mappings'],
      },
      {
        family: 'whitelist',
        udoType: 'WLST',
        metaData: nativeWhiteListSnapshot(),
        patch: { op: 'set', path: ['objectType'], value: 'CO' },
        expectedDiffPath: 'objectType',
        forbiddenRootKeys: ['entries'],
      },
    ]

    for (const tc of cases) {
      const omwName =
        typeof tc.metaData['omwObjectName'] === 'string' ? tc.metaData['omwObjectName'] : 'TEST_1'
      const single = makeSingle(omwName, tc.udoType, tc.metaData, tc.udoSubtype)
      const opened = openWorkbenchDoc({ family: tc.family, single })
      expect(opened.family).toBe(tc.family)
      expect(opened.editable).toBe(true)

      const editableDoc = opened as ComponentWorkbenchDoc
      const initialView = viewEditableComponentDraft(editableDoc)
      expect(initialView.kind).toBe(tc.family)

      const patched = pushWorkbenchPatches(editableDoc, [tc.patch])
      expect(outgoingWireDiffs(patched).some((d) => d.path === tc.expectedDiffPath)).toBe(true)

      const patchedSnap = currentWireSnapshot(patched)
      for (const forbidden of tc.forbiddenRootKeys) {
        expect(Object.hasOwn(patchedSnap, forbidden), `${tc.family}: shadow key ${forbidden}`).toBe(
          false,
        )
      }

      const patchedView = viewEditableComponentDraft(patched as ComponentWorkbenchDoc)
      expect(patchedView.kind).toBe(tc.family)

      const undone = undoWorkbenchDoc(patched)
      expect(outgoingWireDiffs(undone)).toEqual([])

      const redone = redoWorkbenchDoc(undone)
      expect(outgoingWireDiffs(redone).some((d) => d.path === tc.expectedDiffPath)).toBe(true)
    }
  })

  it('AT2a: ComponentEditorPanel renders ReportEditor with getApplicationVersions lookup, surgical WirePatch[], zero shadow writes, KeptAsSavedSection, fallback onChange, and readOnly', async () => {
    const baseClient = createOfflineStudioClient()
    const getApplicationVersions = vi.fn((app: string) => baseClient.getApplicationVersions(app))
    const client: StudioReadClient = { ...baseClient, getApplicationVersions }
    const emitted: Array<readonly WirePatch[]> = []
    const onChangeSpy = vi.fn()

    const native = mount(
      <PanelHarness
        family="report"
        initial={nativeReportSnapshot()}
        studioClient={client}
        mode="patchWire"
        environment="JDV920"
        onPatches={(ps) => emitted.push(ps)}
        onDocChange={onChangeSpy}
      />,
    )
    await native.settle()

    expect(native.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(native.container.querySelector('[data-report-editor]')).not.toBeNull()
    expect(native.container.textContent).toContain('Sample data')

    // Version lookup invokes studioClient.getApplicationVersions with current reportName
    const versionCombo = native.container.querySelector<HTMLInputElement>('#report-version')
    expect(versionCombo).not.toBeNull()
    versionCombo!.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    setInputValue(versionCombo!, 'ZJDE')
    await native.settle(220)
    expect(getApplicationVersions).toHaveBeenCalledWith('R42565')

    // Toggle fireAndForget -> surgical nested WirePatch[] with zero root shadow keys
    const fafSwitch = native.container.querySelector<HTMLInputElement>('#report-fire-and-forget')
    expect(fafSwitch).not.toBeNull()
    fafSwitch!.click()
    await native.settle()
    expect(emitted.at(-1)).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'fireAndForget'],
        value: false,
      },
    ])
    expect(onChangeSpy).not.toHaveBeenCalled()

    // KeptAsSavedSection preserves unknown vendor fields
    const kept = await expandKeptAsSaved(native.container, native.settle)
    expect(kept.rawPaths).toContain('vendorRootTag')
    expect(kept.rawPaths).toContain('vendorUbeTag')
    expect(kept.section.textContent).toContain('keep-report-root')
    expect(kept.section.textContent).toContain('keep-ube')

    // Fallback onChange mode when onPatchWire is omitted
    const fallbackDocs: EditableComponentCodecDocument[] = []
    const fallback = mount(
      <PanelHarness
        family="report"
        initial={nativeReportSnapshot()}
        studioClient={client}
        mode="fallbackOnChange"
        onDocChange={(next) => fallbackDocs.push(next)}
      />,
    )
    await fallback.settle()
    fallback.container.querySelector<HTMLInputElement>('#report-fire-and-forget')!.click()
    await fallback.settle()
    expect(fallbackDocs).toHaveLength(1)
    expect(fallbackDocs[0]?.kind).toBe('report')
    expect(Object.hasOwn(fallbackDocs[0]!.rawSnapshot, 'fireAndForget')).toBe(false)
    expect(Object.hasOwn(fallbackDocs[0]!.rawSnapshot, 'reportName')).toBe(false)

    // Read-only mode
    const ro = mount(
      <PanelHarness
        family="report"
        initial={nativeReportSnapshot()}
        studioClient={client}
        mode="patchWire"
        readOnly
      />,
    )
    await ro.settle()
    expect(ro.container.textContent).toContain('Reserve this component to make changes')
    expect(ro.container.querySelector<HTMLInputElement>('#report-fire-and-forget')?.disabled).toBe(
      true,
    )
  })

  it('AT2b: ComponentEditorPanel renders AttachmentEditor for Audit Sample 51 (File stored in a table, Add, Changes JD Edwards data, schema lookup) and preserves MO unverified fields under KeptAsSavedSection', async () => {
    const baseClient = createOfflineStudioClient()
    const getTableOrViewSchema = vi.fn((table: string) => baseClient.getTableOrViewSchema(table))
    const client: StudioReadClient = { ...baseClient, getTableOrViewSchema }
    const emitted: Array<readonly WirePatch[]> = []
    const onChangeSpy = vi.fn()

    // 1. Audit Sample 51
    const sample51 = mount(
      <PanelHarness
        family="attachment_request"
        initial={sample51AttachmentSnapshot()}
        studioClient={client}
        mode="patchWire"
        environment="JDV920"
        onPatches={(ps) => emitted.push(ps)}
        onDocChange={onChangeSpy}
      />,
    )
    await sample51.settle()

    expect(sample51.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(sample51.container.querySelector('[data-attachment-blob]')).not.toBeNull()
    expect(sample51.container.textContent).toContain('File stored in a table')
    expect(sample51.container.textContent).toContain('Changes JD Edwards data')
    expect(getTableOrViewSchema).toHaveBeenCalledWith('F55BLOB')

    const addBtn = findButton(sample51.container, 'Add')
    expect(addBtn?.getAttribute('aria-pressed')).toBe('true')

    // Switch action to Read -> surgical WirePatch[], zero shadow writes
    const readBtn = findButton(sample51.container, 'Read')
    expect(readBtn).toBeDefined()
    readBtn!.click()
    await sample51.settle()
    expect(emitted.at(-1)).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'blobTableDetails', 'crudOp'],
        value: 'SELECT',
      },
    ])
    expect(onChangeSpy).not.toHaveBeenCalled()

    // Fallback onChange mode
    const fallbackDocs: EditableComponentCodecDocument[] = []
    const fallback = mount(
      <PanelHarness
        family="attachment_request"
        initial={sample51AttachmentSnapshot()}
        studioClient={client}
        mode="fallbackOnChange"
        onDocChange={(next) => fallbackDocs.push(next)}
      />,
    )
    await fallback.settle()
    findButton(fallback.container, 'Delete')!.click()
    await fallback.settle()
    expect(fallbackDocs).toHaveLength(1)
    expect(fallbackDocs[0]?.kind).toBe('attachment_request')
    expect(Object.hasOwn(fallbackDocs[0]!.rawSnapshot, 'blobCrudOp')).toBe(false)
    expect(Object.hasOwn(fallbackDocs[0]!.rawSnapshot, 'blobTableName')).toBe(false)

    // 2. MO mode preserves §8 unverified MO fields disabled + under KeptAsSavedSection
    const mo = mount(
      <PanelHarness
        family="attachment_request"
        initial={moAttachmentSnapshot()}
        studioClient={client}
        mode="patchWire"
      />,
    )
    await mo.settle()
    expect(mo.container.querySelector('[data-attachment-mo]')).not.toBeNull()
    expect(mo.container.querySelector<HTMLInputElement>('#att-mo-structure')?.value).toBe('GT4211A')
    expect(mo.container.querySelector<HTMLInputElement>('#att-mo-structure')?.disabled).toBe(true)
    expect(mo.container.querySelector<HTMLSelectElement>('#att-mo-action')?.disabled).toBe(true)
    const moKept = await expandKeptAsSaved(mo.container, mo.settle)
    expect(moKept.rawPaths).toContain('gtStructureName')
    expect(moKept.rawPaths).toContain('action')
    expect(moKept.rawPaths).toContain('moKeys')
    expect(moKept.rawPaths).toContain('vendorMoTag')
    expect(moKept.section.textContent).toContain('Media object structure')
    expect(moKept.section.textContent).toContain('Media object keys')
    expect(moKept.section.textContent).toContain('Action command')
    expect(moKept.section.textContent).toContain('keep-mo-root')

    // 3. Read-only mode
    const ro = mount(
      <PanelHarness
        family="attachment_request"
        initial={sample51AttachmentSnapshot()}
        studioClient={client}
        mode="patchWire"
        readOnly
      />,
    )
    await ro.settle()
    expect(ro.container.textContent).toContain('Reserve this component to make changes')
    expect(findButton(ro.container, 'Add')?.disabled).toBe(true)
  })

  it('AT2c: ComponentEditorPanel renders WatchlistEditor with onSearchComponents, environment, surgical WirePatch[], KeptAsSavedSection, fallback onChange, and readOnly', async () => {
    const client = createOfflineStudioClient()
    const emitted: Array<readonly WirePatch[]> = []
    const onChangeSpy = vi.fn()
    const onSearchComponents = vi.fn<
      (family: StudioComponentId, query: string) => Promise<readonly UdoCatalogItem[]>
    >(async () => [
      {
        omwObjectName: 'WL_260101088',
        name: 'WL_LateShipments',
        description: 'Late shipments watchlist',
        componentId: 'watchlist_request',
        udoType: 'SREQ',
        udoSubtype: 'WATCHLISTS',
        productCode: '42',
        group: 'Shared',
        lifecycle: 'shared',
      },
    ])

    const native = mount(
      <PanelHarness
        family="watchlist_request"
        initial={nativeWatchlistSnapshot()}
        studioClient={client}
        mode="patchWire"
        environment="JDV920"
        onSearchComponents={onSearchComponents}
        onPatches={(ps) => emitted.push(ps)}
        onDocChange={onChangeSpy}
      />,
    )
    await native.settle()

    expect(native.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(native.container.querySelector('[data-watchlist-returns]')).not.toBeNull()

    // Watchlist lookup forwards onSearchComponents('watchlist_request', query)
    const wlInput = native.container.querySelector<HTMLInputElement>('#wl-target')
    expect(wlInput).not.toBeNull()
    wlInput!.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    setInputValue(wlInput!, 'Late')
    await native.settle(220)
    expect(onSearchComponents).toHaveBeenCalledWith('watchlist_request', 'Late')

    // Toggle forceUpdate -> surgical nested WirePatch[]
    const recount = native.container.querySelector<HTMLInputElement>('#wl-force-update')
    expect(recount).not.toBeNull()
    recount!.click()
    await native.settle()
    expect(emitted.at(-1)).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'watchlistRequest', 'forceUpdate'],
        value: false,
      },
    ])
    expect(onChangeSpy).not.toHaveBeenCalled()

    // KeptAsSavedSection preserves unknown watchlist fields
    const kept = await expandKeptAsSaved(native.container, native.settle)
    expect(kept.rawPaths).toContain('vendorWlTag')
    expect(kept.section.textContent).toContain('keep-wl')

    // Fallback onChange mode
    const fallbackDocs: EditableComponentCodecDocument[] = []
    const fallback = mount(
      <PanelHarness
        family="watchlist_request"
        initial={nativeWatchlistSnapshot()}
        studioClient={client}
        mode="fallbackOnChange"
        onDocChange={(next) => fallbackDocs.push(next)}
      />,
    )
    await fallback.settle()
    fallback.container.querySelector<HTMLInputElement>('#wl-force-update')!.click()
    await fallback.settle()
    expect(fallbackDocs).toHaveLength(1)
    expect(fallbackDocs[0]?.kind).toBe('watchlist_request')
    expect(Object.hasOwn(fallbackDocs[0]!.rawSnapshot, 'forceUpdate')).toBe(false)

    // Read-only mode
    const ro = mount(
      <PanelHarness
        family="watchlist_request"
        initial={nativeWatchlistSnapshot()}
        studioClient={client}
        mode="patchWire"
        readOnly
      />,
    )
    await ro.settle()
    expect(ro.container.textContent).toContain('Reserve this component to make changes')
    expect(ro.container.querySelector<HTMLInputElement>('#wl-force-update')?.disabled).toBe(true)
  })

  it('AT2d: ComponentEditorPanel renders ScheduleEditor with info Banner, disabled intervalType + KeptAsSavedSection, codec-computed intervalMinutes, cron readback, fallback onChange, and readOnly', async () => {
    const client = createOfflineStudioClient()
    const emitted: Array<readonly WirePatch[]> = []
    const onChangeSpy = vi.fn()

    const intervalView = mount(
      <PanelHarness
        family="schedule"
        initial={nativeIntervalScheduleSnapshot()}
        studioClient={client}
        mode="patchWire"
        onPatches={(ps) => emitted.push(ps)}
        onDocChange={onChangeSpy}
      />,
    )
    await intervalView.settle()

    expect(intervalView.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(
      1,
    )
    expect(intervalView.container.textContent).toContain(
      'Attaching a schedule does not start a job',
    )
    expect(intervalView.container.textContent).toContain(
      'Start and stop scheduled jobs in Scheduler',
    )
    expect(
      intervalView.container.querySelector<HTMLSelectElement>('#schedule-interval-type')?.disabled,
    ).toBe(true)

    // Editing interval computes intervalMinutes via codec
    const intInput = intervalView.container.querySelector<HTMLInputElement>('#schedule-interval')
    expect(intInput).not.toBeNull()
    setInputValue(intInput!, '30')
    await intervalView.settle()
    expect(emitted.at(-1)).toEqual([
      { op: 'set', path: ['interval'], value: 30 },
      { op: 'set', path: ['intervalMinutes'], value: 30 },
    ])
    expect(onChangeSpy).not.toHaveBeenCalled()

    // KeptAsSavedSection preserves vendorScheduleFlag & unverified intervalType
    const kept = await expandKeptAsSaved(intervalView.container, intervalView.settle)
    expect(kept.rawPaths).toContain('vendorScheduleFlag')
    expect(kept.rawPaths).toContain('intervalType')
    expect(kept.section.textContent).toContain('keep-schedule')
    expect(kept.section.textContent).toContain('Minutes')

    // Cron mode readback
    const cronView = mount(
      <PanelHarness
        family="schedule"
        initial={nativeCronScheduleSnapshot()}
        studioClient={client}
        mode="patchWire"
      />,
    )
    await cronView.settle()
    expect(cronView.container.textContent).toContain('Attaching a schedule does not start a job')
    expect(cronView.container.querySelector('[data-schedule-summary]')?.textContent).toContain(
      'Runs at 02:00 on weekdays',
    )

    // Fallback onChange mode
    const fallbackDocs: EditableComponentCodecDocument[] = []
    const fallback = mount(
      <PanelHarness
        family="schedule"
        initial={nativeIntervalScheduleSnapshot()}
        studioClient={client}
        mode="fallbackOnChange"
        onDocChange={(next) => fallbackDocs.push(next)}
      />,
    )
    await fallback.settle()
    setInputValue(fallback.container.querySelector<HTMLInputElement>('#schedule-interval')!, '45')
    await fallback.settle()
    expect(fallbackDocs).toHaveLength(1)
    expect(fallbackDocs[0]?.kind).toBe('schedule')
    expect(fallbackDocs[0]?.rawSnapshot['interval']).toBe(45)
    expect(fallbackDocs[0]?.rawSnapshot['intervalMinutes']).toBe(45)

    // Read-only mode
    const ro = mount(
      <PanelHarness
        family="schedule"
        initial={nativeIntervalScheduleSnapshot()}
        studioClient={client}
        mode="patchWire"
        readOnly
      />,
    )
    await ro.settle()
    expect(ro.container.textContent).toContain('Reserve this component to make changes')
    expect(ro.container.querySelector<HTMLInputElement>('#schedule-interval')?.disabled).toBe(true)
  })

  it('AT2e: ComponentEditorPanel renders CrossReferenceEditor with Object type, Direction, Other system ID, ordered inputKeys/outputKeys, external ActionLink, KeptAsSavedSection, fallback onChange, and readOnly', async () => {
    const client = createOfflineStudioClient()
    const emitted: Array<readonly WirePatch[]> = []
    const onChangeSpy = vi.fn()

    const native = mount(
      <PanelHarness
        family="cross_reference"
        initial={nativeCrossReferenceSnapshot()}
        studioClient={client}
        mode="patchWire"
        onPatches={(ps) => emitted.push(ps)}
        onDocChange={onChangeSpy}
      />,
    )
    await native.settle()

    expect(native.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(native.container.querySelector('[data-xref-keys]')).not.toBeNull()
    expect(native.container.querySelector<HTMLInputElement>('#xref-object-type')?.value).toBe(
      'ITEM',
    )
    expect(native.container.querySelector<HTMLInputElement>('#xref-third-party')?.value).toBe('WMS')
    expect(native.container.textContent).toContain('EXT_SKU')
    expect(native.container.textContent).toContain('JDE_LITM')

    const extLink = native.container.querySelector<HTMLAnchorElement>('a[target="_blank"]')
    expect(extLink?.textContent).toContain('Open the cross-reference table in EnterpriseOne')

    // Flip direction -> surgical WirePatch[]
    const outBtn = findButton(native.container, 'Out of JD Edwards')
    expect(outBtn).toBeDefined()
    outBtn!.click()
    await native.settle()
    expect(emitted.at(-1)).toEqual([{ op: 'set', path: ['outbound'], value: true }])
    expect(onChangeSpy).not.toHaveBeenCalled()

    // KeptAsSavedSection preserves unknown fields
    const kept = await expandKeptAsSaved(native.container, native.settle)
    expect(kept.rawPaths).toContain('vendorCustomFlag')
    expect(kept.section.textContent).toContain('keep-xref')

    // Fallback onChange mode
    const fallbackDocs: EditableComponentCodecDocument[] = []
    const fallback = mount(
      <PanelHarness
        family="cross_reference"
        initial={nativeCrossReferenceSnapshot()}
        studioClient={client}
        mode="fallbackOnChange"
        onDocChange={(next) => fallbackDocs.push(next)}
      />,
    )
    await fallback.settle()
    setInputValue(fallback.container.querySelector<HTMLInputElement>('#xref-object-type')!, 'CUST')
    await fallback.settle()
    expect(fallbackDocs).toHaveLength(1)
    expect(fallbackDocs[0]?.kind).toBe('cross_reference')
    expect(fallbackDocs[0]?.rawSnapshot['objectType']).toBe('CUST')
    expect(Object.hasOwn(fallbackDocs[0]!.rawSnapshot, 'crossReferenceType')).toBe(false)

    // Read-only mode
    const ro = mount(
      <PanelHarness
        family="cross_reference"
        initial={nativeCrossReferenceSnapshot()}
        studioClient={client}
        mode="patchWire"
        readOnly
      />,
    )
    await ro.settle()
    expect(ro.container.textContent).toContain('Reserve this component to make changes')
    expect(ro.container.querySelector<HTMLInputElement>('#xref-object-type')?.disabled).toBe(true)
  })

  it('AT2f: ComponentEditorPanel renders WhiteListEditor with Object type, ordered Keys to check + hint, external ActionLink, KeptAsSavedSection, fallback onChange, and readOnly', async () => {
    const client = createOfflineStudioClient()
    const emitted: Array<readonly WirePatch[]> = []
    const onChangeSpy = vi.fn()

    const native = mount(
      <PanelHarness
        family="whitelist"
        initial={nativeWhiteListSnapshot()}
        studioClient={client}
        mode="patchWire"
        onPatches={(ps) => emitted.push(ps)}
        onDocChange={onChangeSpy}
      />,
    )
    await native.settle()

    expect(native.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(native.container.querySelector<HTMLInputElement>('#wl-object-type')?.value).toBe('MCU')
    expect(native.container.textContent).toContain('Keys to check')
    expect(native.container.textContent).toContain(
      'The orchestration stops unless these values are on the approved list in EnterpriseOne',
    )
    expect(native.container.textContent).toContain('BranchPlant')

    const extLink = native.container.querySelector<HTMLAnchorElement>('a[target="_blank"]')
    expect(extLink?.textContent).toContain('Open the white list table in EnterpriseOne')

    // Add key -> surgical WirePatch[]
    const addKeyBtn = findButton(native.container, 'Add key')
    expect(addKeyBtn).toBeDefined()
    addKeyBtn!.click()
    await native.settle()
    expect(emitted.at(-1)).toEqual([{ op: 'insert', path: ['inputKeys'], index: 1, value: '' }])
    expect(onChangeSpy).not.toHaveBeenCalled()

    // KeptAsSavedSection preserves unknown fields
    const kept = await expandKeptAsSaved(native.container, native.settle)
    expect(kept.rawPaths).toContain('vendorExtraSetting')
    expect(kept.section.textContent).toContain('keep-wlst')

    // Fallback onChange mode
    const fallbackDocs: EditableComponentCodecDocument[] = []
    const fallback = mount(
      <PanelHarness
        family="whitelist"
        initial={nativeWhiteListSnapshot()}
        studioClient={client}
        mode="fallbackOnChange"
        onDocChange={(next) => fallbackDocs.push(next)}
      />,
    )
    await fallback.settle()
    setInputValue(fallback.container.querySelector<HTMLInputElement>('#wl-object-type')!, 'CO')
    await fallback.settle()
    expect(fallbackDocs).toHaveLength(1)
    expect(fallbackDocs[0]?.kind).toBe('whitelist')
    expect(fallbackDocs[0]?.rawSnapshot['objectType']).toBe('CO')
    expect(Object.hasOwn(fallbackDocs[0]!.rawSnapshot, 'entries')).toBe(false)

    // Read-only mode
    const ro = mount(
      <PanelHarness
        family="whitelist"
        initial={nativeWhiteListSnapshot()}
        studioClient={client}
        mode="patchWire"
        readOnly
      />,
    )
    await ro.settle()
    expect(ro.container.textContent).toContain('Reserve this component to make changes')
    expect(ro.container.querySelector<HTMLInputElement>('#wl-object-type')?.disabled).toBe(true)
  })

  it('AT3: OrchestratorStudio renders ScheduleEditor for SCH_260101040 inside a single surface and commits WirePatch[] edits, while Workflow stays in read-only inspection mode with writes disabled', async () => {
    const client = createOfflineStudioClient()
    const { container, settle } = mount(<OrchestratorStudio studioClient={client} />)
    await settle(60)

    const familySelect = container.querySelector<HTMLSelectElement>('#orch-component-type')
    expect(familySelect).not.toBeNull()

    // Select schedule -> ScheduleEditor inside a single surface (no read-only JSON fallback)
    setSelectValue(familySelect!, 'schedule')
    await settle(80)
    expect(container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(container.textContent).not.toContain('is for inspection only')
    expect(container.textContent).toContain('Attaching a schedule does not start a job')
    expect(container.querySelector('[data-schedule-interval-row]')).not.toBeNull()
    expect(container.querySelector('[data-schedule-summary]')?.textContent).toContain(
      'Runs every 1440 minutes',
    )

    // Edit interval -> commits WirePatch[] cleanly (set interval + clear stale intervalMinutes)
    const intervalInput = container.querySelector<HTMLInputElement>('#schedule-interval')
    expect(intervalInput).not.toBeNull()
    setInputValue(intervalInput!, '60')
    await settle(60)
    expect(container.textContent).toContain('Review changes (2)')

    // Select jet_development -> read-only inspection mode with write controls disabled
    setSelectValue(familySelect!, 'jet_development')
    await settle(80)
    expect(container.textContent).toContain('is for inspection only')
    expect(container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(0)

    const lcBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Lifecycle and publishing'),
    )
    expect(lcBtn).toBeDefined()
    lcBtn!.click()
    await settle(60)
    expect(container.textContent).toContain('This component is for inspection only')

    const saveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Save to SANDBOX'),
    )
    const reserveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'Reserve',
    )
    expect(saveBtn?.disabled).toBe(true)
    expect(reserveBtn?.disabled).toBe(true)
  })
})
