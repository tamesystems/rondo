// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender, type SelectOptionGroup } from '@tamesystems/rondo-ui'

import {
  AttachmentEditor,
  type AttachmentEditorProps,
  type AttachmentTableOption,
} from './attachment-editor.tsx'
import { changesJdeData, readAttachmentEditorModel } from './attachment-editor-model.ts'
import { effectsOf } from './effects.ts'
import { applyWirePatches, diffWireTrees, readWirePath, type WirePatch } from './graph-ir.ts'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioReadClient, StudioTableColumnInfo } from './studio-client.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`; record them for assertions.
const insertedRules: string[] = []
CSSStyleSheet.prototype.insertRule = (rule: string) => {
  insertedRules.push(rule)
  return 0
}

function sample51Fixture(): Record<string, unknown> {
  return {
    name: 'SREQ_BlobInsert51',
    omwObjectName: 'SREQ_51JDE',
    shortDesc: 'Insert invoice PDF into table',
    vendorRootTag: 'keep-root',
    serviceRequestSteps: [
      {
        type: 'attachments',
        appendOnNewLine: false,
        blobTable: true,
        htmlText: false,
        richText: false,
        vendorStepTag: 'keep-step',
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

function moNativeFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_MoList',
    shortDesc: 'List record attachments',
    vendorRootTag: 'keep-mo-root',
    serviceRequestSteps: [
      {
        type: 'attachments',
        moStructure: 'GT4211A',
        action: 'list',
        moKey: '1001|SO|00001',
        appendOnNewLine: false,
        htmlText: false,
        richText: false,
        keepTempFiles: false,
        overwriteFile: false,
      },
    ],
  }
}

function moGtFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_MoGt',
    serviceRequestSteps: [
      {
        type: 'attachments',
        gtStructureName: 'GT4211A',
        action: 'upload',
        moKeys: [{ name: 'DOCO', value: '1001' }, { name: 'DCTO', value: 'SO' }, '00001'],
        appendOnNewLine: false,
        htmlText: false,
        richText: false,
        keepTempFiles: false,
        overwriteFile: false,
      },
    ],
  }
}

function assertNoShadowKeys(doc: Readonly<Record<string, unknown>>): void {
  const step = (doc['serviceRequestSteps'] as Record<string, unknown>[] | undefined)?.[0]
  for (const key of [
    'blobTableName',
    'blobCrudOp',
    'blobColumnAlias',
    'blobFileName',
    'isBlobTable',
    'tableName',
    'crudOp',
  ]) {
    expect(Object.hasOwn(doc, key), `unexpected root shadow key ${key}`).toBe(false)
    if (step) {
      expect(Object.hasOwn(step, key), `unexpected step shadow key ${key}`).toBe(false)
    }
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
    settle: async (ms = 25) => {
      await new Promise((r) => setTimeout(r, ms))
      root.flush()
    },
  }
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    root.dispose()
    container.remove()
  }
  document.body.replaceChildren()
})

function findButton(container: ParentNode, label: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
  )
}

function findButtonContaining(
  container: ParentNode,
  snippet: string,
): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    (b.textContent ?? '').includes(snippet),
  )
}

function findControlByLabel<T extends HTMLElement>(
  container: ParentNode,
  labelText: string,
): T | undefined {
  const label = Array.from(container.querySelectorAll<HTMLLabelElement>('label')).find(
    (el) => el.textContent?.trim() === labelText,
  )
  const id = label?.getAttribute('for')
  return id
    ? ((container.querySelector<T>(`#${CSS.escape(id)}`) ?? undefined) as T | undefined)
    : undefined
}

function setInputValue(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function makeStudioClient(overrides?: Partial<StudioReadClient>): StudioReadClient {
  return {
    ...createOfflineStudioClient(),
    mode: 'live',
    environment: 'JDV920',
    ...overrides,
  }
}

const F55BLOB_COLS: readonly StudioTableColumnInfo[] = [
  { alias: 'BLOBDATA', title: 'Document Content', dataType: 'Binary', table: 'F55BLOB' },
  { alias: 'DOCPDF', title: 'Invoice PDF', dataType: 'Binary', table: 'F55BLOB' },
  { alias: 'DOCO', title: 'Order Number', dataType: 'Numeric', table: 'F55BLOB' },
]

const TABLE_CATALOG: readonly AttachmentTableOption[] = [
  { value: 'F55BLOB', label: 'Stored Invoice Files', targetType: 'table' },
  { value: 'F55DOCS', label: 'Archived Documents', targetType: 'table' },
]

const VALUE_GROUPS: readonly SelectOptionGroup[] = [
  {
    label: 'Inputs',
    options: [
      { value: '${InvoiceFile}', label: 'InvoiceFile (File)' },
      { value: '${PdfName}', label: 'PdfName (String)' },
      { value: '${OrderNo}', label: 'OrderNo (Numeric)' },
      { value: '${OrderType}', label: 'OrderType (String)' },
    ],
  },
]

interface HarnessProps {
  readonly initial: Record<string, unknown>
  readonly studioClient?: StudioReadClient | undefined
  readonly readOnly?: boolean | undefined
  readonly canReserve?: boolean | undefined
  readonly onReserve?: (() => void) | undefined
  readonly environment?: string | undefined
  readonly offline?: boolean | undefined
  readonly valueOptions?: readonly SelectOptionGroup[] | undefined
  readonly tableOptions?: readonly AttachmentTableOption[] | undefined
  readonly onSearchTables?:
    | ((query: string) => Promise<readonly AttachmentTableOption[]>)
    | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], nextSnapshot: Record<string, unknown>) => void)
    | undefined
}

function AttachmentHarness(handle: Handle<HarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: AttachmentEditorProps = {
      rawSnapshot: snapshot,
      studioClient: p.studioClient,
      readOnly: p.readOnly,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      environment: p.environment,
      offline: p.offline,
      valueOptions: p.valueOptions,
      tableOptions: p.tableOptions,
      onSearchTables: p.onSearchTables,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    }
    return <AttachmentEditor {...props} />
  }
}

describe('op1-c2b-attachment-editor', () => {
  it('AT1: renders audit sample 51 in File stored in a table mode with Add selected, risk-badge 1:1 agreement with effectsOf, schema-fed File column with typed fallback, and surgical WirePatches with zero shadow writes', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const getSchema = vi.fn(async (table: string) =>
      table.toUpperCase() === 'F55BLOB' ? F55BLOB_COLS : [],
    )
    const client = makeStudioClient({ getTableOrViewSchema: getSchema })

    const { container, settle } = mount(
      <AttachmentHarness
        initial={sample51Fixture()}
        studioClient={client}
        tableOptions={TABLE_CATALOG}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )
    await settle(40)

    // 5-band surface
    expect(container.querySelector('[data-component-editor-surface]')).not.toBeNull()
    const targetBand = container.querySelector<HTMLElement>('[data-editor-band="target"]')!
    const modeBand = container.querySelector<HTMLElement>('[data-editor-band="mode"]')!
    const workBand = container.querySelector<HTMLElement>('[data-editor-band="work"]')!
    expect(targetBand).not.toBeNull()
    expect(modeBand).not.toBeNull()
    expect(workBand).not.toBeNull()

    // Mode SegmentedControl role="group": File stored in a table active
    const modeGroup = modeBand.querySelector<HTMLElement>('[role="group"]')!
    expect(modeGroup).not.toBeNull()
    expect(findButton(modeGroup, 'File stored in a table')?.getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(findButton(modeGroup, 'Attachments on a record')?.getAttribute('aria-pressed')).toBe(
      'false',
    )

    // Action SegmentedControl role="group": Add (INSERT) selected, warning StatusBadge beside it
    const actionGroup = workBand.querySelector<HTMLElement>('[role="group"][aria-label="Action"]')!
    expect(actionGroup).not.toBeNull()
    expect(findButton(actionGroup, 'Read')?.getAttribute('aria-pressed')).toBe('false')
    expect(findButton(actionGroup, 'Add')?.getAttribute('aria-pressed')).toBe('true')
    expect(findButton(actionGroup, 'Replace')?.getAttribute('aria-pressed')).toBe('false')
    expect(findButton(actionGroup, 'Delete')?.getAttribute('aria-pressed')).toBe('false')

    const actionRow = actionGroup.parentElement!
    expect(actionRow.textContent).toContain('Changes JD Edwards data')
    expect(changesJdeData(sample51Fixture())).toBe(true)

    // Toggle Action through SELECT, UPDATE, DELETE, INSERT — badge agrees 1:1 with changesJdeData & effectsOf
    const opChecks = [
      ['Read', 'SELECT', false],
      ['Replace', 'UPDATE', true],
      ['Delete', 'DELETE', true],
      ['Add', 'INSERT', true],
    ] as const
    for (const [btnLabel, expectedOp, expectedMutates] of opChecks) {
      findButton(actionGroup, btnLabel)!.click()
      await settle()
      const last = emitted.at(-1)!
      expect(last.patches).toEqual([
        {
          op: 'set',
          path: ['serviceRequestSteps', 0, 'blobTableDetails', 'crudOp'],
          value: expectedOp,
        },
      ])
      expect(changesJdeData(last.next)).toBe(expectedMutates)
      expect(effectsOf('attachment_request', last.next).some((e) => e.kind === 'write-jde')).toBe(
        expectedMutates,
      )
      if (expectedMutates) {
        expect(actionRow.textContent).toContain('Changes JD Edwards data')
      } else {
        expect(actionRow.textContent).not.toContain('Changes JD Edwards data')
      }
    }

    // File column LookupField fed by studioClient.getTableOrViewSchema('F55BLOB')
    expect(getSchema).toHaveBeenCalledWith('F55BLOB')
    const colInput = findControlByLabel<HTMLInputElement>(targetBand, 'File column')!
    expect(colInput.getAttribute('role')).toBe('combobox')
    expect(colInput.value).toBe('Document Content')
    colInput.focus()
    await settle(200)
    const docPdfOpt = Array.from(targetBand.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (o) => (o.textContent ?? '').includes('DOCPDF'),
    )
    expect(docPdfOpt).toBeDefined()
    docPdfOpt!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'blobTableDetails', 'blobColumnAlias'],
        value: 'DOCPDF',
      },
    ])

    // Table LookupField picks another table; schema returns [] so File column switches to typed fallback
    const tableInput = findControlByLabel<HTMLInputElement>(targetBand, 'Table')!
    expect(tableInput.getAttribute('role')).toBe('combobox')
    tableInput.focus()
    await settle(200)
    const docsOpt = Array.from(targetBand.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (o) => (o.textContent ?? '').includes('F55DOCS'),
    )
    expect(docsOpt).toBeDefined()
    docsOpt!.click()
    await settle(40)
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'blobTableDetails', 'tableName'],
        value: 'F55DOCS',
      },
    ])
    expect(getSchema).toHaveBeenCalledWith('F55DOCS')

    const typedColInput = findControlByLabel<HTMLInputElement>(targetBand, 'File column')!
    expect(typedColInput.getAttribute('role')).toBeNull()
    setInputValue(typedColInput, 'RAWFILE')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'blobTableDetails', 'blobColumnAlias'],
        value: 'RAWFILE',
      },
    ])

    // File name, Remove switch, Save result to, Save number of rows changed to
    const fileInput = findControlByLabel<HTMLInputElement>(workBand, 'File name')!
    expect(fileInput.value).toBe('${InvoiceFile}')
    setInputValue(fileInput, '${PdfName}')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'blobTableDetails', 'fileName'],
        value: '${PdfName}',
      },
    ])

    const removeSw = findControlByLabel<HTMLButtonElement>(
      workBand,
      'Remove the uploaded file afterwards',
    )!
    expect(removeSw.getAttribute('role')).toBe('switch')
    expect(removeSw.getAttribute('aria-checked')).toBe('false')
    removeSw.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'blobTableDetails', 'removeFile'],
        value: true,
      },
    ])

    const statusInput = findControlByLabel<HTMLInputElement>(workBand, 'Save the result to')!
    expect(statusInput.value).toBe('InsertStatus')
    setInputValue(statusInput, 'OutStatus')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'blobTableDetails', 'statusVariable'],
        value: 'OutStatus',
      },
    ])

    const rowsInput = findControlByLabel<HTMLInputElement>(
      workBand,
      'Save the number of rows changed to',
    )!
    expect(rowsInput.value).toBe('RowsInserted')
    setInputValue(rowsInput, 'OutRows')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'blobTableDetails', 'numRowsChangedVariable'],
        value: 'OutRows',
      },
    ])

    // Which row row list over blobTableFields[]: edit, add, move, delete
    expect(workBand.textContent).toContain('Which row')
    expect(workBand.textContent).toContain('1 key')
    findButtonContaining(workBand, 'DOCO')!.click()
    await settle()
    setInputValue(findControlByLabel<HTMLInputElement>(workBand, 'Value')!, '${NewOrderNo}')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'blobTableDetails', 'blobTableFields', 0, 'value'],
        value: '${NewOrderNo}',
      },
    ])

    findButton(workBand, 'Add row key')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'insert',
        path: ['serviceRequestSteps', 0, 'blobTableDetails', 'blobTableFields'],
        index: 1,
        value: { ddAlias: '', type: '', value: '' },
      },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(workBand, 'Column')!, 'DCTO')
    await settle()
    setInputValue(findControlByLabel<HTMLInputElement>(workBand, 'Type')!, 'String')
    await settle()
    setInputValue(findControlByLabel<HTMLInputElement>(workBand, 'Value')!, '${OrderType}')
    await settle()

    const moveUpBtns = Array.from(
      workBand.querySelectorAll<HTMLButtonElement>('button[aria-label="Move up"]'),
    )
    moveUpBtns[1]!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'move',
        path: ['serviceRequestSteps', 0, 'blobTableDetails', 'blobTableFields'],
        fromIndex: 1,
        toIndex: 0,
      },
    ])
    expect(
      readAttachmentEditorModel(emitted.at(-1)!.next).blob.blobTableFields.map((r) => r.ddAlias),
    ).toEqual(['DCTO', 'DOCO'])

    const removeBtns = Array.from(
      workBand.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove row key"]'),
    )
    removeBtns[0]!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'delete',
        path: ['serviceRequestSteps', 0, 'blobTableDetails', 'blobTableFields'],
        index: 0,
      },
    ])

    // Zero shadow writes and vendor fields preserved
    const finalDoc = emitted.at(-1)!.next
    assertNoShadowKeys(finalDoc)
    expect(readWirePath(finalDoc, ['vendorRootTag']).value).toBe('keep-root')
    expect(readWirePath(finalDoc, ['serviceRequestSteps', 0, 'vendorStepTag']).value).toBe(
      'keep-step',
    )
    expect(
      readWirePath(finalDoc, ['serviceRequestSteps', 0, 'blobTableDetails', 'vendorBlobTag']).value,
    ).toBe('keep-blob')

    // Failed schema fetch shows warning Banner with Try again + typed fallback for File column
    let attempts = 0
    const flakyClient = makeStudioClient({
      getTableOrViewSchema: vi.fn(async () => {
        attempts += 1
        if (attempts === 1) {
          throw new Error('Schema service offline')
        }
        return F55BLOB_COLS
      }),
    })
    const { container: errC, settle: errSettle } = mount(
      <AttachmentHarness initial={sample51Fixture()} studioClient={flakyClient} />,
    )
    await errSettle(40)
    expect(errC.textContent).toContain("Couldn't load columns for F55BLOB from JD Edwards")
    expect(
      findControlByLabel<HTMLInputElement>(errC, 'File column')!.getAttribute('role'),
    ).toBeNull()
    findButton(errC, 'Show error details')!.click()
    await errSettle()
    expect(errC.textContent).toContain('Schema service offline')
    findButton(errC, 'Try again')!.click()
    await errSettle(40)
    expect(errC.textContent).not.toContain("Couldn't load columns for F55BLOB from JD Edwards")
    expect(findControlByLabel<HTMLInputElement>(errC, 'File column')!.getAttribute('role')).toBe(
      'combobox',
    )

    // Value picker mode when valueOptions is supplied
    const { container: vpC } = mount(
      <AttachmentHarness initial={sample51Fixture()} valueOptions={VALUE_GROUPS} />,
    )
    expect(findControlByLabel<HTMLSelectElement>(vpC, 'File name')!.tagName).toBe('SELECT')

    // Offline studioClient shows Sample data badge rather than claiming live JDE data
    const { container: offC, settle: offSettle } = mount(
      <AttachmentHarness initial={sample51Fixture()} studioClient={createOfflineStudioClient()} />,
    )
    await offSettle(40)
    expect(offC.textContent).toContain('Sample data')
    expect(offC.textContent).not.toContain('Loaded from')

    // Discards stale getTableOrViewSchema reply when Table changes mid-flight
    let resolveFirst!: (cols: readonly StudioTableColumnInfo[]) => void
    const staleClient = makeStudioClient({
      getTableOrViewSchema: vi.fn((table: string) => {
        if (table === 'F55BLOB') {
          return new Promise<readonly StudioTableColumnInfo[]>((res) => {
            resolveFirst = res
          })
        }
        return Promise.resolve([
          { alias: 'NEWCOL', title: 'New Binary Column', dataType: 'Binary', table: 'F55DOCS' },
        ])
      }),
    })
    const { container: staleC, settle: staleSettle } = mount(
      <AttachmentHarness
        initial={sample51Fixture()}
        studioClient={staleClient}
        tableOptions={TABLE_CATALOG}
      />,
    )
    await staleSettle(20)
    const staleTbl = findControlByLabel<HTMLInputElement>(staleC, 'Table')!
    staleTbl.focus()
    await staleSettle(200)
    Array.from(staleC.querySelectorAll<HTMLElement>('[role="option"]'))
      .find((o) => (o.textContent ?? '').includes('F55DOCS'))!
      .click()
    await staleSettle(40)
    resolveFirst(F55BLOB_COLS)
    await staleSettle(40)
    const staleCol = findControlByLabel<HTMLInputElement>(staleC, 'File column')!
    expect(staleCol.getAttribute('role')).toBe('combobox')
    staleCol.focus()
    await staleSettle(200)
    const staleOpts = Array.from(staleC.querySelectorAll<HTMLElement>('[role="option"]')).map(
      (o) => o.textContent ?? '',
    )
    expect(staleOpts.some((t) => t.includes('NEWCOL'))).toBe(true)
    expect(staleOpts.some((t) => t.includes('DOCPDF'))).toBe(false)
  })

  it('AT2: renders Media Object snapshots in Attachments on a record mode with §8 unverified fields read-only + Kept as saved hint + KeptAsSavedSection, while verified switches emit surgical WirePatches', async () => {
    // 1. Native moStructure + moKey snapshot
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <AttachmentHarness
        initial={moNativeFixture()}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    const modeBand = container.querySelector<HTMLElement>('[data-editor-band="mode"]')!
    expect(findButton(modeBand, 'Attachments on a record')?.getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(findButton(modeBand, 'File stored in a table')?.getAttribute('aria-pressed')).toBe(
      'false',
    )

    // §8 unverified fields read-only/disabled with Kept as saved hint
    const structInput = findControlByLabel<HTMLInputElement>(container, 'Attachment structure')!
    expect(structInput.value).toBe('GT4211A')
    expect(structInput.disabled).toBe(true)
    const structHint = container.querySelector(`#${CSS.escape(structInput.id)}-hint`)
    expect(structHint?.textContent).toContain('Kept as saved')

    const actionSelect = findControlByLabel<HTMLSelectElement>(container, 'Action')!
    expect(actionSelect.value).toBe('list')
    expect(actionSelect.disabled).toBe(true)
    const actionHint = container.querySelector(`#${CSS.escape(actionSelect.id)}-hint`)
    expect(actionHint?.textContent).toContain('Kept as saved')
    expect(container.textContent).not.toContain('Changes JD Edwards data')

    const moKeyInput = findControlByLabel<HTMLInputElement>(container, 'Record key')!
    expect(moKeyInput.value).toBe('1001|SO|00001')
    expect(moKeyInput.disabled).toBe(true)
    expect(container.querySelector(`#${CSS.escape(moKeyInput.id)}-hint`)?.textContent).toContain(
      'Kept as saved',
    )

    // KeptAsSavedSection renders in Band 5 for unverified/unmodeled fields
    expect(
      container.querySelector(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      ),
    ).not.toBeNull()

    // Verified switches emit surgical WirePatches
    const switchSpecs = [
      ['Add to the end on a new line', 'appendOnNewLine'],
      ['The text is HTML', 'htmlText'],
      ['The text is rich text', 'richText'],
      ['Keep temporary files', 'keepTempFiles'],
      ['Overwrite existing files', 'overwriteFile'],
    ] as const
    for (const [label, wireKey] of switchSpecs) {
      const sw = findControlByLabel<HTMLButtonElement>(container, label)!
      expect(sw.getAttribute('role')).toBe('switch')
      expect(sw.disabled).toBe(false)
      expect(sw.getAttribute('aria-checked')).toBe('false')
      const before = emitted.at(-1)?.next ?? moNativeFixture()
      sw.click()
      await settle()
      const last = emitted.at(-1)!
      expect(diffWireTrees(before, last.next).map((d) => d.path)).toEqual([
        `serviceRequestSteps[0].${wireKey}`,
      ])
      expect(
        findControlByLabel<HTMLButtonElement>(container, label)!.getAttribute('aria-checked'),
      ).toBe('true')
    }

    // 2. gtStructureName + moKeys[] + write action ('upload') snapshot
    const { container: gtC, settle: gtSettle } = mount(
      <AttachmentHarness initial={moGtFixture()} />,
    )
    expect(findControlByLabel<HTMLInputElement>(gtC, 'Attachment structure')!.value).toBe('GT4211A')
    expect(findControlByLabel<HTMLInputElement>(gtC, 'Attachment structure')!.disabled).toBe(true)
    expect(findControlByLabel<HTMLSelectElement>(gtC, 'Action')!.disabled).toBe(true)
    expect(gtC.textContent).toContain('Changes JD Edwards data')
    expect(gtC.textContent).toContain('Record keys')
    expect(gtC.textContent).toContain('3 keys')
    expect(gtC.textContent).toContain('DOCO')
    expect(gtC.textContent).toContain('1001')
    expect(gtC.textContent).toContain('Kept as saved')
    expect(findButton(gtC, 'Add key')).toBeUndefined()

    // Expanding a moKeys row shows disabled Key name & Value fields with Kept as saved hint
    findButtonContaining(gtC, 'DOCO')!.click()
    await gtSettle()
    expect(findControlByLabel<HTMLInputElement>(gtC, 'Key name')!.disabled).toBe(true)
    expect(findControlByLabel<HTMLInputElement>(gtC, 'Value')!.disabled).toBe(true)

    // KeptAsSavedSection surfaces unverified gtStructureName / moKeys / action
    const keptBtn = gtC
      .querySelector('[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]')!
      .querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!
    keptBtn.click()
    await gtSettle()
    expect(
      gtC.querySelector('[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]')!
        .textContent,
    ).toContain('Media object structure')
    expect(
      gtC.querySelector('[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]')!
        .textContent,
    ).toContain('Media object keys')
    expect(
      gtC.querySelector('[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]')!
        .textContent,
    ).toContain('Action command')
  })

  it('AT3: opens renderModeSwitchConfirmModal with plain-English discardSummary when switching populated modes, emits nothing on cancel, and emits planned WirePatches on confirm', async () => {
    // 1a. Opaque blobTableDetails key (vendorBlobTag) blocks switching to Attachments on a record
    const opaqueEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> =
      []
    const { container: oC, settle: oS } = mount(
      <AttachmentHarness
        initial={sample51Fixture()}
        onPatches={(patches, next) => opaqueEmitted.push({ patches, next })}
      />,
    )
    const blockedMoBtn = findButton(
      oC.querySelector('[data-editor-band="mode"]')!,
      'Attachments on a record',
    )!
    expect(blockedMoBtn.disabled).toBe(true)
    blockedMoBtn.click()
    await oS()
    expect(oC.querySelector('dialog')).toBeNull()
    expect(opaqueEmitted).toHaveLength(0)

    // 1b. Clean modeled BLOB table -> Attachments on a record opens confirmation modal
    const cleanBlob = sample51Fixture()
    delete (
      (cleanBlob['serviceRequestSteps'] as Record<string, unknown>[])[0]![
        'blobTableDetails'
      ] as Record<string, unknown>
    )['vendorBlobTag']
    const blobEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container: bC, settle: bS } = mount(
      <AttachmentHarness
        initial={cleanBlob}
        onPatches={(patches, next) => blobEmitted.push({ patches, next })}
      />,
    )

    findButton(bC.querySelector('[data-editor-band="mode"]')!, 'Attachments on a record')!.click()
    await bS()
    expect(blobEmitted).toHaveLength(0)

    const dialog = bC.querySelector<HTMLElement>('dialog')!
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain('Switch to Attachments on a record?')
    expect(dialog.textContent).toContain('The file table settings and 1 row key will be removed')
    expect(dialog.textContent).not.toMatch(/\bBLOB\b|crudOp/)

    // Cancel emits nothing and closes modal
    findButton(dialog, 'Keep File stored in a table')!.click()
    await bS()
    expect(bC.querySelector('dialog')).toBeNull()
    expect(blobEmitted).toHaveLength(0)

    // Reopen and confirm emits planned WirePatches
    findButton(bC.querySelector('[data-editor-band="mode"]')!, 'Attachments on a record')!.click()
    await bS()
    const dialog2 = bC.querySelector<HTMLElement>('dialog')!
    findButton(dialog2, 'Switch to Attachments on a record')!.click()
    await bS()
    expect(bC.querySelector('dialog')).toBeNull()
    expect(blobEmitted).toHaveLength(1)
    expect(readAttachmentEditorModel(blobEmitted[0]!.next).mode).toBe('media_object')
    expect(
      readWirePath(blobEmitted[0]!.next, ['serviceRequestSteps', 0, 'blobTableDetails']).present,
    ).toBe(false)

    // 2a. Gated Media Object (gtStructureName/moKeys/action) blocks switching to File stored in a table
    const gatedMoEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> =
      []
    const { container: gC, settle: gS } = mount(
      <AttachmentHarness
        initial={moGtFixture()}
        onPatches={(patches, next) => gatedMoEmitted.push({ patches, next })}
      />,
    )
    const blockedSwitchBtn = findButton(
      gC.querySelector('[data-editor-band="mode"]')!,
      'File stored in a table',
    )!
    expect(blockedSwitchBtn.disabled).toBe(true)
    blockedSwitchBtn.click()
    await gS()
    expect(gC.querySelector('dialog')).toBeNull()
    expect(gatedMoEmitted).toHaveLength(0)

    // 2b. Editable Media Object -> File stored in a table confirms and switches cleanly
    const moEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container: mC, settle: mS } = mount(
      <AttachmentHarness
        initial={{
          serviceRequestSteps: [
            { type: 'attachments', moStructure: 'ABGT', moKey: 'AN8', appendOnNewLine: true },
          ],
        }}
        onPatches={(patches, next) => moEmitted.push({ patches, next })}
      />,
    )
    findButton(mC.querySelector('[data-editor-band="mode"]')!, 'File stored in a table')!.click()
    await mS()
    expect(moEmitted).toHaveLength(0)
    const moDlg = mC.querySelector<HTMLElement>('dialog')!
    expect(moDlg).not.toBeNull()
    expect(moDlg.textContent).toContain('Switch to File stored in a table?')
    expect(moDlg.textContent).toContain('record attachment settings')

    findButton(moDlg, 'Switch to File stored in a table')!.click()
    await mS()
    expect(mC.querySelector('dialog')).toBeNull()
    expect(moEmitted).toHaveLength(1)
    expect(readAttachmentEditorModel(moEmitted[0]!.next).mode).toBe('blob_table')
    expect(
      readWirePath(moEmitted[0]!.next, ['serviceRequestSteps', 0, 'moStructure']).present,
    ).toBe(false)

    // 3. Empty snapshot mode switch needs no confirmation modal and emits immediately
    const emptyEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container: eC, settle: eS } = mount(
      <AttachmentHarness
        initial={{}}
        onPatches={(patches, next) => emptyEmitted.push({ patches, next })}
      />,
    )
    findButton(eC.querySelector('[data-editor-band="mode"]')!, 'File stored in a table')!.click()
    await eS()
    expect(eC.querySelector('dialog')).toBeNull()
    expect(emptyEmitted).toHaveLength(1)
    expect(readAttachmentEditorModel(emptyEmitted[0]!.next).mode).toBe('blob_table')
  })

  it('AT4: renders empty snapshot in readOnly mode with Band 1 read-only banner, all controls disabled, and satisfies §7 guardrails and WRITING_STYLE.md', async () => {
    const onReserve = vi.fn()
    const onPatches = vi.fn()
    const { container } = mount(
      <AttachmentHarness
        initial={{}}
        readOnly
        canReserve
        onReserve={onReserve}
        onPatches={onPatches}
      />,
    )

    // Band 1 read-only banner + Reserve action
    const notices = container.querySelector<HTMLElement>('[data-editor-band="notices"]')!
    expect(notices).not.toBeNull()
    expect(notices.textContent).toContain('Reserve this component to make changes')
    findButton(notices, 'Reserve')!.click()
    expect(onReserve).toHaveBeenCalledTimes(1)

    // All mode buttons, inputs, selects, and switches are disabled
    const modeBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-editor-band="mode"] button'),
    )
    expect(modeBtns.length).toBe(2)
    expect(modeBtns.every((b) => b.disabled)).toBe(true)

    const switches = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="switch"]'))
    expect(switches.length).toBe(5)
    expect(switches.every((b) => b.disabled)).toBe(true)
    expect(findControlByLabel<HTMLInputElement>(container, 'Attachment structure')!.disabled).toBe(
      true,
    )
    expect(findControlByLabel<HTMLSelectElement>(container, 'Action')!.disabled).toBe(true)
    expect(onPatches).not.toHaveBeenCalled()

    // Empty read-only without reserve authority
    const { container: noRes } = mount(
      <AttachmentHarness initial={{}} readOnly canReserve={false} />,
    )
    expect(noRes.textContent).toContain('You can view this component but not change it')
    expect(findButton(noRes, 'Reserve')).toBeUndefined()

    // Empty BLOB table read-only hides Add row key and disables all controls
    const { container: roBlob } = mount(
      <AttachmentHarness
        initial={{ serviceRequestSteps: [{ type: 'attachments', blobTable: true }] }}
        readOnly
      />,
    )
    expect(findControlByLabel<HTMLInputElement>(roBlob, 'Table')!.disabled).toBe(true)
    expect(findControlByLabel<HTMLInputElement>(roBlob, 'File column')!.disabled).toBe(true)
    expect(findControlByLabel<HTMLInputElement>(roBlob, 'File name')!.disabled).toBe(true)
    expect(findButton(roBlob, 'Add row key')).toBeUndefined()
    expect(roBlob.textContent).not.toMatch(/\b0 keys?\b|\(0\)/i)

    // §7 guardrails + WRITING_STYLE.md static & rendered checks
    const srcPath = resolve(import.meta.dirname, 'attachment-editor.tsx')
    const source = readFileSync(srcPath, 'utf8')
    const lines = source.split('\n')

    expect(lines.length).toBeLessThanOrEqual(350)
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(source).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    expect(source).not.toMatch(/fontSize\s*:\s*['"][\d.]+(?:px|rem)['"]/)
    expect(source).not.toMatch(/text-transform|textTransform/)
    expect(source).not.toMatch(/\b(?:Section|card)\b/)
    expect(source).not.toMatch(/<(?:select|input|button|dialog)\b/)
    expect(source).not.toMatch(/(['"`])(?:(?!\1)[^\\\n])*\.\.\.(?:(?!\1)[^\\\n])*\1/)
    expect(lines.every((line) => (line.match(/`/g)?.length ?? 0) % 2 === 0)).toBe(true)

    // Rendered primary labels contain zero BLOB/MO/UDO/OMW jargon or ASCII ellipsis
    const { container: renderedBlob } = mount(<AttachmentHarness initial={sample51Fixture()} />)
    const { container: renderedMo } = mount(<AttachmentHarness initial={moNativeFixture()} />)
    for (const root of [renderedBlob, renderedMo, container]) {
      const labels = Array.from(root.querySelectorAll('label, button, [role="alert"], p'))
        .map((el) => el.textContent ?? '')
        .join(' ')
      expect(labels).not.toMatch(/\b(?:BLOB|MO|UDO|OMW)\b/)
      expect(labels).not.toContain('...')
    }
  })
})
