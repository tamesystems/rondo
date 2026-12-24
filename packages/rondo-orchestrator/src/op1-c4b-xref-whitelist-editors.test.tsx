// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender, type SelectOption, type SelectOptionGroup } from '@tamesystems/rondo-ui'

import { applyWirePatches, type WirePatch } from './graph-ir.ts'
import {
  CrossReferenceEditor,
  WhiteListEditor,
  type CrossReferenceEditorProps,
  type WhiteListEditorProps,
} from './xref-whitelist-editors.tsx'
import { readCrossReferenceEditorModel, readWhiteListEditorModel } from './xref-whitelist-model.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`; record them for assertions.
const insertedRules: string[] = []
CSSStyleSheet.prototype.insertRule = (rule: string) => {
  insertedRules.push(rule)
  return 0
}

function rulesFor(el: Element | null | undefined): string {
  if (!el) {
    return ''
  }
  const classes = Array.from(el.classList)
  return insertedRules
    .filter((rule) => classes.some((name) => rule.includes(`.${name}`)))
    .join('\n')
}

function nativeCrossReferenceSnapshot(): Record<string, unknown> {
  return {
    name: 'XREF_ItemMap',
    objectType: 'ITEM',
    outbound: false,
    thirdPartyAppId: 'WMS',
    inputKeys: ['EXT_SKU'],
    outputKeys: ['JDE_LITM'],
    productCode: '41',
    vendorCustomFlag: 'keep-me',
  }
}

function nativeWhiteListSnapshot(): Record<string, unknown> {
  return {
    name: 'WLST_AllowedPlants',
    objectType: 'MCU',
    inputKeys: ['BranchPlant'],
    productCode: '41',
    vendorExtraSetting: 'preserve-me',
  }
}

function aliasedWhiteListSnapshot(): Record<string, unknown> {
  return {
    name: 'WLST_Legacy',
    entries: ['A', 'B'],
    vendorTag: 'keep-alias',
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
    settle: async (ms = 20) => {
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

function setSelectValue(select: HTMLSelectElement, value: string): void {
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

interface XrefHarnessProps {
  readonly initial: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly canReserve?: boolean | undefined
  readonly onReserve?: (() => void) | undefined
  readonly objectTypeOptions?: readonly SelectOption[] | undefined
  readonly onSearchObjectTypes?: ((query: string) => Promise<readonly SelectOption[]>) | undefined
  readonly valueOptions?: readonly SelectOptionGroup[] | undefined
  readonly tableHref?: string | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], nextSnapshot: Record<string, unknown>) => void)
    | undefined
}

function XrefHarness(handle: Handle<XrefHarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: CrossReferenceEditorProps = {
      rawSnapshot: snapshot,
      readOnly: p.readOnly,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      objectTypeOptions: p.objectTypeOptions,
      onSearchObjectTypes: p.onSearchObjectTypes,
      valueOptions: p.valueOptions,
      tableHref: p.tableHref,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    }
    return <CrossReferenceEditor {...props} />
  }
}

interface WhiteListHarnessProps {
  readonly initial: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly canReserve?: boolean | undefined
  readonly onReserve?: (() => void) | undefined
  readonly objectTypeOptions?: readonly SelectOption[] | undefined
  readonly onSearchObjectTypes?: ((query: string) => Promise<readonly SelectOption[]>) | undefined
  readonly tableHref?: string | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], nextSnapshot: Record<string, unknown>) => void)
    | undefined
}

function WhiteListHarness(handle: Handle<WhiteListHarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: WhiteListEditorProps = {
      rawSnapshot: snapshot,
      readOnly: p.readOnly,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      objectTypeOptions: p.objectTypeOptions,
      onSearchObjectTypes: p.onSearchObjectTypes,
      tableHref: p.tableHref,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    }
    return <WhiteListEditor {...props} />
  }
}

describe('op1-c4b-xref-whitelist-editors', () => {
  it('AT1: renders CrossReferenceEditor in 5-band surface with target controls, side-by-side ordered key lists stacking at 720px, external EnterpriseOne ActionLink, KeptAsSavedSection, and surgical WirePatches with zero shadow writes', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const valueOptions: readonly SelectOptionGroup[] = [
      {
        label: 'Inputs',
        options: [
          { value: 'SourceSystem', label: 'SourceSystem (String)' },
          { value: 'AppId', label: 'AppId (String)' },
        ],
      },
    ]

    const { container, settle } = mount(
      <XrefHarness
        initial={nativeCrossReferenceSnapshot()}
        valueOptions={valueOptions}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // Renders inside shared 5-band surface
    expect(container.querySelector('[data-component-editor-surface]')).not.toBeNull()
    const targetBand = container.querySelector<HTMLElement>('[data-editor-band="target"]')
    expect(targetBand).not.toBeNull()

    // Object type typed fallback edits surgically
    const objInput = findControlByLabel<HTMLInputElement>(targetBand!, 'Object type')
    expect(objInput?.value).toBe('ITEM')
    setInputValue(objInput!, 'ADDRESS')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([{ op: 'set', path: ['objectType'], value: 'ADDRESS' }])

    // Direction SegmentedControl role="group"
    const dirGroup = targetBand!.querySelector<HTMLElement>(
      '[role="group"][aria-label="Direction"]',
    )
    expect(dirGroup).not.toBeNull()
    expect(findButton(dirGroup!, 'Into JD Edwards')?.getAttribute('aria-pressed')).toBe('true')
    expect(findButton(dirGroup!, 'Out of JD Edwards')?.getAttribute('aria-pressed')).toBe('false')
    findButton(dirGroup!, 'Out of JD Edwards')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([{ op: 'set', path: ['outbound'], value: true }])
    expect(findButton(dirGroup!, 'Out of JD Edwards')?.getAttribute('aria-pressed')).toBe('true')

    findButton(dirGroup!, 'Into JD Edwards')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([{ op: 'set', path: ['outbound'], value: false }])

    // Other system's ID: Fixed -> edit -> From a value (value picker) -> back to Fixed
    const tpGroup = targetBand!.querySelector<HTMLElement>(
      '[role="group"][aria-label="Other system\'s ID"]',
    )
    expect(tpGroup).not.toBeNull()
    expect(findButton(tpGroup!, 'Fixed')?.getAttribute('aria-pressed')).toBe('true')
    expect(findButton(tpGroup!, 'From a value')?.getAttribute('aria-pressed')).toBe('false')

    const tpInput = findControlByLabel<HTMLInputElement>(targetBand!, "Other system's ID")
    expect(tpInput?.tagName).toBe('INPUT')
    expect(tpInput?.value).toBe('WMS')
    setInputValue(tpInput!, 'SAP')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['thirdPartyAppId'], value: 'SAP' },
    ])

    findButton(tpGroup!, 'From a value')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['thirdPartyAppId'], value: '${SAP}' },
    ])
    expect(findButton(tpGroup!, 'From a value')?.getAttribute('aria-pressed')).toBe('true')

    // Missing source badge for 'SAP' not in valueOptions, then select 'SourceSystem'
    expect(targetBand!.textContent).toContain('Missing source')
    const tpSelect = findControlByLabel<HTMLSelectElement>(targetBand!, "Other system's ID")
    expect(tpSelect?.tagName).toBe('SELECT')
    setSelectValue(tpSelect!, 'SourceSystem')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['thirdPartyAppId'], value: '${SourceSystem}' },
    ])
    expect(targetBand!.textContent).not.toContain('Missing source')

    // Switch back to Fixed unwraps ${SourceSystem} -> SourceSystem
    findButton(tpGroup!, 'Fixed')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['thirdPartyAppId'], value: 'SourceSystem' },
    ])
    expect(findControlByLabel<HTMLInputElement>(targetBand!, "Other system's ID")?.tagName).toBe(
      'INPUT',
    )

    // Side-by-side ordered row lists stacking under @container (max-width: 720px)
    const keysGrid = container.querySelector<HTMLElement>('[data-xref-keys]')
    expect(keysGrid).not.toBeNull()
    expect(rulesFor(keysGrid)).toContain('@container (max-width: 720px)')

    const lookupPane = container.querySelector<HTMLElement>('[aria-label="Keys to look up"]')
    const returnedPane = container.querySelector<HTMLElement>('[aria-label="Keys returned"]')
    expect(lookupPane).not.toBeNull()
    expect(returnedPane).not.toBeNull()
    expect(lookupPane!.textContent).toContain('Keys to look up')
    expect(lookupPane!.textContent).toContain('1 key')
    expect(returnedPane!.textContent).toContain('Keys returned')
    expect(returnedPane!.textContent).toContain('1 key')

    // Edit, insert, move, delete on Keys to look up
    findButtonContaining(lookupPane!, 'EXT_SKU')!.click()
    await settle()
    setInputValue(findControlByLabel<HTMLInputElement>(lookupPane!, 'Key name')!, 'EXT_ITEM')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['inputKeys', 0], value: 'EXT_ITEM' },
    ])

    findButton(lookupPane!, 'Add lookup key')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'insert', path: ['inputKeys'], index: 1, value: '' },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(lookupPane!, 'Key name')!, 'EXT_UOM')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['inputKeys', 1], value: 'EXT_UOM' },
    ])

    const inMoveUpBtns = Array.from(
      lookupPane!.querySelectorAll<HTMLButtonElement>('button[aria-label="Move up"]'),
    )
    inMoveUpBtns[1]!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'move', path: ['inputKeys'], fromIndex: 1, toIndex: 0 },
    ])
    expect(
      readCrossReferenceEditorModel(emitted.at(-1)!.next).inputKeys.map((k) => k.value),
    ).toEqual(['EXT_UOM', 'EXT_ITEM'])

    const inRemoveBtns = Array.from(
      lookupPane!.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove lookup key"]'),
    )
    inRemoveBtns[0]!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([{ op: 'delete', path: ['inputKeys'], index: 0 }])

    // Edit, insert, move, delete on Keys returned
    findButtonContaining(returnedPane!, 'JDE_LITM')!.click()
    await settle()
    setInputValue(findControlByLabel<HTMLInputElement>(returnedPane!, 'Key name')!, 'JDE_ITM')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['outputKeys', 0], value: 'JDE_ITM' },
    ])

    findButton(returnedPane!, 'Add returned key')!.click()
    await settle()
    setInputValue(findControlByLabel<HTMLInputElement>(returnedPane!, 'Key name')!, 'JDE_UOM')
    await settle()
    const outMoveDownBtns = Array.from(
      returnedPane!.querySelectorAll<HTMLButtonElement>('button[aria-label="Move down"]'),
    )
    outMoveDownBtns[0]!.click()
    await settle()
    expect(
      readCrossReferenceEditorModel(emitted.at(-1)!.next).outputKeys.map((k) => k.value),
    ).toEqual(['JDE_UOM', 'JDE_ITM'])

    const outRemoveBtns = Array.from(
      returnedPane!.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove returned key"]'),
    )
    outRemoveBtns[1]!.click()
    await settle()
    expect(
      readCrossReferenceEditorModel(emitted.at(-1)!.next).outputKeys.map((k) => k.value),
    ).toEqual(['JDE_UOM'])

    // External ActionLink labelled 'Open the cross-reference table in EnterpriseOne'
    const extLink = Array.from(container.querySelectorAll<HTMLAnchorElement>('a')).find((a) =>
      (a.textContent ?? '').includes('Open the cross-reference table in EnterpriseOne'),
    )
    expect(extLink).toBeDefined()
    expect(extLink!.getAttribute('target')).toBe('_blank')
    expect(extLink!.getAttribute('rel')).toBe('noreferrer')
    expect(extLink!.getAttribute('href')).toBeTruthy()

    // KeptAsSavedSection in Band 5 surfaces unmodeled vendorCustomFlag
    expect(
      container.querySelector(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      ),
    ).not.toBeNull()

    // Zero shadow writes; sibling keys preserved
    const finalDoc = emitted.at(-1)!.next
    expect(finalDoc['vendorCustomFlag']).toBe('keep-me')
    expect(finalDoc['productCode']).toBe('41')
    expect(Object.hasOwn(finalDoc, 'entries')).toBe(false)
    expect(Object.hasOwn(finalDoc, 'mappings')).toBe(false)
    expect(Object.hasOwn(finalDoc, 'crossReferenceType')).toBe(false)

    // LookupField mode when objectTypeOptions is provided + safe custom tableHref
    const lookupEmitted: Array<readonly WirePatch[]> = []
    const { container: lkContainer, settle: lkSettle } = mount(
      <XrefHarness
        initial={nativeCrossReferenceSnapshot()}
        objectTypeOptions={[
          { value: 'ITEM', label: 'Item Master' },
          { value: 'ADDRESS', label: 'Address Book' },
        ]}
        tableHref="https://jas.example.com/jde/ShortcutLauncher?OID=P952000_W952000A"
        onPatches={(patches) => lookupEmitted.push(patches)}
      />,
    )
    const combo = findControlByLabel<HTMLInputElement>(lkContainer, 'Object type')!
    expect(combo.getAttribute('role')).toBe('combobox')
    combo.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await lkSettle()
    const addrOpt = Array.from(lkContainer.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (o) => (o.textContent ?? '').includes('Address Book'),
    )
    expect(addrOpt).toBeDefined()
    addrOpt!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    addrOpt!.click()
    await lkSettle()
    expect(lookupEmitted.at(-1)).toEqual([{ op: 'set', path: ['objectType'], value: 'ADDRESS' }])
    const customLink = lkContainer.querySelector<HTMLAnchorElement>('a')!
    expect(customLink.getAttribute('href')).toBe(
      'https://jas.example.com/jde/ShortcutLauncher?OID=P952000_W952000A',
    )

    // Unsafe javascript: href is rejected and falls back to safe E1 path
    const { container: safeContainer } = mount(
      <XrefHarness initial={{}} tableHref="javascript:alert(1)" />,
    )
    expect(safeContainer.querySelector<HTMLAnchorElement>('a')!.getAttribute('href')).not.toMatch(
      /^javascript:/i,
    )
  })

  it('AT2: renders empty CrossReferenceEditor in readOnly mode with Band 1 read-only banner, clean empty states, no zero-count noise, and disabled edit controls', async () => {
    const onReserve = vi.fn()
    const onPatches = vi.fn()
    const { container } = mount(
      <XrefHarness initial={{}} readOnly canReserve onReserve={onReserve} onPatches={onPatches} />,
    )

    // Band 1 shows shared read-only banner and Reserve action
    const notices = container.querySelector<HTMLElement>('[data-editor-band="notices"]')
    expect(notices).not.toBeNull()
    expect(notices!.textContent).toContain('Reserve this component to make changes')
    findButton(notices!, 'Reserve')!.click()
    expect(onReserve).toHaveBeenCalledTimes(1)

    // Empty-state messages render cleanly with zero-count noise hidden
    expect(container.textContent).toContain('No lookup keys yet')
    expect(container.textContent).toContain('No returned keys yet')
    expect(container.textContent).not.toMatch(/\b0 keys?\b|\(0\)/i)
    expect(
      container.querySelector(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      ),
    ).toBeNull()

    // Edit controls are disabled and Add/Remove/Move buttons are omitted
    expect(findControlByLabel<HTMLInputElement>(container, 'Object type')!.disabled).toBe(true)
    expect(findControlByLabel<HTMLInputElement>(container, "Other system's ID")!.disabled).toBe(
      true,
    )
    const dirBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[aria-label="Direction"] button'),
    )
    expect(dirBtns.length).toBe(2)
    expect(dirBtns.every((b) => b.disabled)).toBe(true)
    const tpBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[aria-label="Other system\'s ID"] button'),
    )
    expect(tpBtns.length).toBe(2)
    expect(tpBtns.every((b) => b.disabled)).toBe(true)
    expect(findButton(container, 'Add lookup key')).toBeUndefined()
    expect(findButton(container, 'Add returned key')).toBeUndefined()
    expect(container.querySelector('button[aria-label="Move up"]')).toBeNull()
    expect(onPatches).not.toHaveBeenCalled()

    // Without reserve permission, Reserve action is omitted
    const { container: noRes } = mount(<XrefHarness initial={{}} readOnly canReserve={false} />)
    expect(noRes.textContent).toContain('You can view this component but not change it')
    expect(findButton(noRes, 'Reserve')).toBeUndefined()

    // Editable empty snapshot allows switching Other system's ID to From a value and typing a value name
    const emptyEmitted: Array<readonly WirePatch[]> = []
    const { container: edEmpty, settle: edSettle } = mount(
      <XrefHarness initial={{}} onPatches={(patches) => emptyEmitted.push(patches)} />,
    )
    const tpGroup = edEmpty.querySelector<HTMLElement>(
      '[role="group"][aria-label="Other system\'s ID"]',
    )!
    findButton(tpGroup, 'From a value')!.click()
    await edSettle()
    expect(emptyEmitted).toHaveLength(0)
    expect(findButton(tpGroup, 'From a value')?.getAttribute('aria-pressed')).toBe('true')
    setInputValue(findControlByLabel<HTMLInputElement>(edEmpty, "Other system's ID")!, 'AppId')
    await edSettle()
    expect(emptyEmitted.at(-1)).toEqual([
      { op: 'set', path: ['thirdPartyAppId'], value: '${AppId}' },
    ])
  })

  it('AT3: renders WhiteListEditor for native inputKeys and aliased entries snapshots with Object type, Keys to check, exact section hint, external ActionLink, KeptAsSavedSection, and surgical WirePatches', async () => {
    // 1. Native White List snapshot
    const nativeEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> =
      []
    const { container: nC, settle: nS } = mount(
      <WhiteListHarness
        initial={nativeWhiteListSnapshot()}
        onPatches={(patches, next) => nativeEmitted.push({ patches, next })}
      />,
    )

    expect(nC.querySelector('[data-component-editor-surface]')).not.toBeNull()
    const nObj = findControlByLabel<HTMLInputElement>(nC, 'Object type')!
    expect(nObj.value).toBe('MCU')
    setInputValue(nObj, 'CO')
    await nS()
    expect(nativeEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['objectType'], value: 'CO' },
    ])

    // Keys to check + exact section hint
    expect(nC.textContent).toContain('Keys to check')
    expect(nC.textContent).toContain(
      'The orchestration stops unless these values are on the approved list in EnterpriseOne',
    )
    expect(nC.textContent).toContain('1 key')

    // Add, edit, reorder, remove on native inputKeys[]
    findButton(nC, 'Add key')!.click()
    await nS()
    expect(nativeEmitted.at(-1)!.patches).toEqual([
      { op: 'insert', path: ['inputKeys'], index: 1, value: '' },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(nC, 'Key name')!, 'Company')
    await nS()
    expect(nativeEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['inputKeys', 1], value: 'Company' },
    ])

    const nMoveUp = Array.from(
      nC.querySelectorAll<HTMLButtonElement>('button[aria-label="Move up"]'),
    )
    nMoveUp[1]!.click()
    await nS()
    expect(nativeEmitted.at(-1)!.patches).toEqual([
      { op: 'move', path: ['inputKeys'], fromIndex: 1, toIndex: 0 },
    ])
    expect(
      readWhiteListEditorModel(nativeEmitted.at(-1)!.next).inputKeys.map((k) => k.value),
    ).toEqual(['Company', 'BranchPlant'])

    const nRemove = Array.from(
      nC.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove key"]'),
    )
    nRemove[1]!.click()
    await nS()
    expect(nativeEmitted.at(-1)!.patches).toEqual([{ op: 'delete', path: ['inputKeys'], index: 1 }])

    const nFinal = nativeEmitted.at(-1)!.next
    expect(nFinal['inputKeys']).toEqual(['Company'])
    expect(Object.hasOwn(nFinal, 'entries')).toBe(false)
    expect(nFinal['vendorExtraSetting']).toBe('preserve-me')

    // External ActionLink + KeptAsSavedSection
    const wlLink = Array.from(nC.querySelectorAll<HTMLAnchorElement>('a')).find((a) =>
      (a.textContent ?? '').includes('Open the white list table in EnterpriseOne'),
    )
    expect(wlLink).toBeDefined()
    expect(wlLink!.getAttribute('target')).toBe('_blank')
    expect(wlLink!.getAttribute('rel')).toBe('noreferrer')
    expect(
      nC.querySelector('[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]'),
    ).not.toBeNull()

    // 2. Aliased White List snapshot (entries[])
    const aliasEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container: aC, settle: aS } = mount(
      <WhiteListHarness
        initial={aliasedWhiteListSnapshot()}
        objectTypeOptions={[{ value: 'MCU', label: 'Business Unit' }]}
        onPatches={(patches, next) => aliasEmitted.push({ patches, next })}
      />,
    )

    // Object type renders LookupField when objectTypeOptions is provided
    expect(findControlByLabel<HTMLInputElement>(aC, 'Object type')!.getAttribute('role')).toBe(
      'combobox',
    )
    expect(aC.textContent).toContain('2 keys')

    // Edit existing aliased row
    findButtonContaining(aC, 'A')!.click()
    await aS()
    setInputValue(findControlByLabel<HTMLInputElement>(aC, 'Key name')!, 'A_NEW')
    await aS()
    expect(aliasEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['entries', 0], value: 'A_NEW' },
    ])

    // Add, reorder, and remove target entries[] with zero inputKeys shadow write
    findButton(aC, 'Add key')!.click()
    await aS()
    expect(aliasEmitted.at(-1)!.patches).toEqual([
      { op: 'insert', path: ['entries'], index: 2, value: '' },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(aC, 'Key name')!, 'C')
    await aS()
    const aMoveUp = Array.from(
      aC.querySelectorAll<HTMLButtonElement>('button[aria-label="Move up"]'),
    )
    aMoveUp[2]!.click()
    await aS()
    expect(aliasEmitted.at(-1)!.patches).toEqual([
      { op: 'move', path: ['entries'], fromIndex: 2, toIndex: 1 },
    ])
    const aRemove = Array.from(
      aC.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove key"]'),
    )
    aRemove[0]!.click()
    await aS()
    expect(aliasEmitted.at(-1)!.patches).toEqual([{ op: 'delete', path: ['entries'], index: 0 }])

    const aFinal = aliasEmitted.at(-1)!.next
    expect(aFinal['entries']).toEqual(['C', 'B'])
    expect(Object.hasOwn(aFinal, 'inputKeys')).toBe(false)
    expect(aFinal['vendorTag']).toBe('keep-alias')

    // 3. Empty readOnly White List
    const { container: roWl } = mount(<WhiteListHarness initial={{}} readOnly canReserve={false} />)
    expect(roWl.textContent).toContain('You can view this component but not change it')
    expect(roWl.textContent).toContain('No keys to check yet')
    expect(roWl.textContent).not.toMatch(/\b0 keys?\b|\(0\)/i)
    expect(findControlByLabel<HTMLInputElement>(roWl, 'Object type')!.disabled).toBe(true)
    expect(findButton(roWl, 'Add key')).toBeUndefined()
  })

  it('AT4: enforces §7 guardrails and WRITING_STYLE.md across source and rendered editors', () => {
    const srcPath = resolve(import.meta.dirname, 'xref-whitelist-editors.tsx')
    const source = readFileSync(srcPath, 'utf8')
    const lines = source.split('\n')

    // Production file stays strictly <= 350 lines
    expect(lines.length).toBeLessThanOrEqual(350)

    // No hardcoded colors, px/rem font sizes, or uppercase transforms
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(source).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    expect(source).not.toMatch(/fontSize\s*:\s*['"][\d.]+(?:px|rem)['"]/)
    expect(source).not.toMatch(/text-transform|textTransform/)

    // No card / Section nested boxes from rondo-ui
    expect(source).not.toMatch(/\b(?:Section|card)\b/)

    // No raw native form/dialog controls
    expect(source).not.toMatch(/<(?:select|input|button|dialog)\b/)

    // No ASCII ellipsis in user-facing string literals
    expect(source).not.toMatch(/(['"`])(?:(?!\1)[^\\\n])*\.\.\.(?:(?!\1)[^\\\n])*\1/)

    // Both editors render real surfaces with zero raw jargon (XREF, WLST, UDO, OMW) in primary text
    const { container: xrefEl } = mount(<XrefHarness initial={nativeCrossReferenceSnapshot()} />)
    const { container: wlEl } = mount(<WhiteListHarness initial={nativeWhiteListSnapshot()} />)
    expect(xrefEl.querySelector('[data-component-editor-surface]')).not.toBeNull()
    expect(wlEl.querySelector('[data-component-editor-surface]')).not.toBeNull()

    for (const el of [xrefEl, wlEl]) {
      const visibleText = el.textContent ?? ''
      expect(visibleText).not.toMatch(/\b(?:XREF|WLST|UDO|OMW)\b/)
      expect(visibleText).not.toContain('...')
    }

    // All user-facing string literals stay on a single line (no multi-line template literals)
    expect(lines.every((line) => (line.match(/`/g)?.length ?? 0) % 2 === 0)).toBe(true)
  })
})
