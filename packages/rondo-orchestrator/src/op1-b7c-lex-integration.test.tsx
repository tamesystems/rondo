// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { requestRender } from '@tamesystems/rondo-ui'

import {
  ComponentEditorPanel,
  type EditableComponentCodecDocument,
} from './ComponentEditorPanel.tsx'
import {
  applyWirePatches,
  parseComponentDocument,
  type LogicExtensionDoc,
  type WirePatch,
} from './component-codecs.ts'
import { LEX_STATEMENT_PALETTE } from './lex-editor-model.ts'
import { LogicExtensionEditor } from './LogicExtensionEditor.tsx'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { WorkbenchAsyncTicket } from './workbench-doc.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

const UNSUPPORTED_WORKFLOW = {
  type: 'workflow',
  lineNumber: 7,
  title: 'Start WF',
  parameters: { processName: 'WF_APPROVAL', version: '1', opaque: { keep: [1, true, null] } },
}

function makeSample23Raw(options?: {
  readonly isValid?: boolean
  readonly extraStatements?: readonly Record<string, unknown>[]
  readonly variables?: readonly Record<string, unknown>[]
  readonly testSuite?: readonly Record<string, unknown>[]
}): Record<string, unknown> {
  const lexDef = {
    isValid: options?.isValid ?? true,
    specVersion: '2',
    maxControlId: 10,
    maxStructId: 2,
    maxVarId: 0,
    name: 'LEX_Sample23',
    structure: [
      { id: 1, name: 'InputAmt', dataType: 'Numeric', ioType: 'IN', dict: 'AEXP', required: true },
      { id: 2, name: 'OutStatus', dataType: 'String', ioType: 'OUT', dict: 'EV01' },
    ],
    variables: options?.variables ?? [],
    statements: [
      {
        type: 'assign',
        lineNumber: 1,
        title: 'Init',
        description: 'Initialize status',
        parameters: { target: { dict: 'EV01' }, source: { value: '0' } },
      },
      {
        type: 'tableIO',
        lineNumber: 2,
        title: 'Fetch F0101',
        parameters: { name: 'F0101', operation: 'fetchSingle' },
      },
      {
        type: 'if',
        lineNumber: 3,
        title: 'Check Amt',
        parameters: {
          condition: { left: { dict: 'InputAmt' }, operation: '>', right: { value: '0' } },
          if: { statements: [] },
          else: { statements: [] },
        },
      },
      {
        type: 'while',
        lineNumber: 4,
        title: 'Loop Rows',
        parameters: {
          condition: { left: { dict: 'WhileLoop1' }, operation: '<', right: { value: '10' } },
          statements: [],
        },
      },
      {
        type: 'bsfn',
        lineNumber: 5,
        title: 'Call BSFN',
        parameters: { templateName: 'B4200310', name: 'BeginDoc' },
      },
      {
        type: 'error',
        lineNumber: 6,
        title: 'Emit Error',
        description: 'Invalid amount',
        parameters: { level: 'error' },
      },
      ...(options?.extraStatements ?? [UNSUPPORTED_WORKFLOW]),
    ],
    testSuite: options?.testSuite ?? [],
  }
  return {
    name: 'LEX_Sample23',
    shortDesc: 'Sample 23 LEX',
    description: 'Native lexDefinition fixture',
    studioVersion: '9.2.26.2',
    udoDependencies: [],
    lexDefinition: JSON.stringify(lexDef),
  }
}

function parseLexDoc(raw: Record<string, unknown>): LogicExtensionDoc {
  const parsed = parseComponentDocument('logic_extension', raw, 'LEX_Sample23')
  if (parsed.kind !== 'logic_extension') {
    throw new Error('Expected logic_extension doc')
  }
  return parsed
}

function decodeLex(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return JSON.parse(String(raw['lexDefinition'])) as Record<string, unknown>
}

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []

function mount(node: RemixNode): { container: HTMLElement; flush: () => void } {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  root.flush()
  mounted.push({ root, container })
  return { container, flush: () => root.flush() }
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    root.dispose()
    container.remove()
  }
  document.body.replaceChildren()
})

function findButton(container: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.getAttribute('aria-label') === text || b.textContent?.trim() === text,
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

function findTab(container: ParentNode, labelPrefix: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((t) =>
    (t.textContent ?? '').includes(labelPrefix),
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

function assertAllLexJsonKeyPatches(patches: readonly WirePatch[]): void {
  expect(patches.length).toBeGreaterThan(0)
  for (const patch of patches) {
    expect('path' in patch).toBe(true)
    if ('path' in patch) {
      expect(patch.path[0]).toEqual({ jsonKey: 'lexDefinition' })
    }
  }
}

function assertNoCodecCountersVisible(container: HTMLElement): void {
  const text = container.textContent ?? ''
  expect(text).not.toContain('maxControlId')
  expect(text).not.toContain('maxStructId')
  expect(text).not.toContain('maxVarId')
  expect(text).not.toContain('specVersion')
}

function makeTicket(revision = 0) {
  return {
    sessionId: 1,
    docLoadId: 1,
    family: 'logic_extension' as const,
    omwObjectName: 'LEX_Sample23',
    revision,
    baseFingerprint: 'fp',
  }
}

interface EditorHarnessProps {
  readonly initial: LogicExtensionDoc
  readonly viaPanel?: boolean | undefined
  readonly provideOnPatchWire?: boolean | undefined
  readonly readOnly?: boolean | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], next: LogicExtensionDoc) => void)
    | undefined
  readonly onFallbackChange?: ((next: LogicExtensionDoc) => void) | undefined
}

function EditorHarness(handle: Handle<EditorHarnessProps>) {
  let doc = handle.props.initial
  let revision = 0
  return () => {
    const p = handle.props
    const onPatchWire = p.provideOnPatchWire
      ? (patches: readonly WirePatch[]) => {
          const nextRaw = applyWirePatches(doc.rawSnapshot, patches)
          doc = parseLexDoc(nextRaw)
          revision += 1
          p.onPatches?.(patches, doc)
          requestRender(handle)
        }
      : undefined
    const onChange = (next: EditableComponentCodecDocument) => {
      if (next.kind !== 'logic_extension') {
        return
      }
      doc = next
      revision += 1
      p.onFallbackChange?.(next)
      requestRender(handle)
    }
    const common = {
      doc,
      studioClient: createOfflineStudioClient(),
      onChange,
      onPatchWire,
      readOnly: p.readOnly,
      captureEditTicket: () => makeTicket(revision),
      isEditTicketCurrent: (t: WorkbenchAsyncTicket) => t.revision === revision,
    }
    if (p.viaPanel) {
      return (
        <ComponentEditorPanel
          {...common}
          commitComponentEditWithTicket={(next) => {
            onChange(next)
            return 'applied'
          }}
        />
      )
    }
    return (
      <LogicExtensionEditor
        {...common}
        commitEdit={(next) => {
          onChange(next)
          return 'applied'
        }}
      />
    )
  }
}

function assertSample23TabsAndOutline(container: HTMLElement): {
  readonly master: HTMLElement
  readonly detail: HTMLElement
} {
  const tablist = container.querySelector('[role="tablist"]')
  expect(tablist).not.toBeNull()
  const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
  expect(tabs).toHaveLength(4)
  expect(tabs[0]?.textContent).toContain('Inputs and outputs')
  expect(tabs[0]?.textContent).toContain('2')
  expect(tabs[1]?.textContent?.trim()).toBe('Variables')
  expect(tabs[2]?.textContent).toContain('Logic')
  expect(tabs[2]?.textContent).toContain('7')
  expect(tabs[2]?.getAttribute('aria-selected')).toBe('true')
  expect(tabs[3]?.textContent?.trim()).toBe('Tests')
  expect(container.textContent).toContain('Valid')
  assertNoCodecCountersVisible(container)

  const master = container.querySelector<HTMLElement>('[data-lex-outline-master]')
  const detail = container.querySelector<HTMLElement>('[data-lex-statement-detail]')
  expect(master).not.toBeNull()
  expect(detail).not.toBeNull()
  const rows = Array.from(master!.querySelectorAll<HTMLElement>('[data-lex-stmt-row]'))
  expect(rows).toHaveLength(7)
  expect(rows.map((r) => r.getAttribute('data-lex-stmt-line'))).toEqual([
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
    '7',
  ])
  return { master: master!, detail: detail! }
}

function assertFallbackAndReadOnly(): void {
  const fallbackChanges: LogicExtensionDoc[] = []
  const fallbackMount = mount(
    <EditorHarness
      initial={parseLexDoc(makeSample23Raw())}
      viaPanel={false}
      provideOnPatchWire={false}
      onFallbackChange={(next) => fallbackChanges.push(next)}
    />,
  )
  findTab(fallbackMount.container, 'Variables')!.click()
  fallbackMount.flush()
  findButton(fallbackMount.container, 'Add variable')!.click()
  fallbackMount.flush()
  expect(fallbackChanges).toHaveLength(1)
  expect(decodeLex(fallbackChanges[0]!.rawSnapshot)['maxVarId']).toBe(1)
  expect((decodeLex(fallbackChanges[0]!.rawSnapshot)['variables'] as unknown[]).length).toBe(1)

  const invalidMount = mount(
    <EditorHarness
      initial={parseLexDoc(makeSample23Raw({ isValid: false }))}
      viaPanel={true}
      provideOnPatchWire={true}
      readOnly={true}
    />,
  )
  expect(invalidMount.container.textContent).toContain('Has errors')
  expect(findButton(invalidMount.container, 'Add statement')).toBeUndefined()

  const editorSrc = readFileSync(resolve(import.meta.dirname, 'LogicExtensionEditor.tsx'), 'utf8')
  expect(editorSrc).not.toMatch(/\bcardBox\b/)
}

describe('op1-b7c-lex-integration: §6.8 4-tab outline & lexDefinition patching in LogicExtensionEditor', () => {
  it('AT1: renders Sample 23 4-tab bar with counts and Valid badge, sequential outline, read-only workflow detail, surgical lexDefinition patches, and fallback onChange without exposing ID counters', () => {
    const emitted: WirePatch[][] = []
    let latestDoc = parseLexDoc(makeSample23Raw())
    const origWorkflowJson = JSON.stringify(UNSUPPORTED_WORKFLOW)

    const { container, flush } = mount(
      <EditorHarness
        initial={latestDoc}
        viaPanel={true}
        provideOnPatchWire={true}
        onPatches={(patches, next) => {
          emitted.push([...patches])
          latestDoc = next
        }}
      />,
    )

    const { master, detail } = assertSample23TabsAndOutline(container)

    // Selecting unsupported workflow statement shows kept-as-saved notice read-only
    findButtonContaining(master, 'Workflow: Start WF')!.click()
    flush()
    expect(detail.textContent).toContain(
      'This statement is kept as saved. Editing it here arrives in a later release',
    )
    expect(detail.querySelectorAll('button, input, select, textarea')).toHaveLength(0)

    // Edit supported statement (assign) -> emits surgical { jsonKey: 'lexDefinition' } patch
    findButtonContaining(master, 'Set EV01 to "0"')!.click()
    flush()
    const labelInput = findControlByLabel<HTMLInputElement>(detail, 'Label')
    expect(labelInput?.value).toBe('Init')
    setInputValue(labelInput!, 'Initialize status')
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)
    expect(
      (decodeLex(latestDoc.rawSnapshot)['statements'] as Record<string, unknown>[])[0]?.['title'],
    ).toBe('Initialize status')

    // Switch to Inputs and outputs tab -> add structure item -> increments maxStructId & emits lexDefinition patch
    findTab(container, 'Inputs and outputs')!.click()
    flush()
    findButton(container, 'Add input or output')!.click()
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)
    expect(decodeLex(latestDoc.rawSnapshot)['maxStructId']).toBe(3)
    expect((decodeLex(latestDoc.rawSnapshot)['structure'] as unknown[]).length).toBe(3)
    expect(findTab(container, 'Inputs and outputs')?.textContent).toContain('3')

    // Switch to Variables tab -> add variable -> increments maxVarId & emits lexDefinition patch
    findTab(container, 'Variables')!.click()
    flush()
    findButton(container, 'Add variable')!.click()
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)
    expect(decodeLex(latestDoc.rawSnapshot)['maxVarId']).toBe(1)
    expect((decodeLex(latestDoc.rawSnapshot)['variables'] as unknown[]).length).toBe(1)
    expect(findTab(container, 'Variables')?.textContent).toContain('1')

    // Codec metadata stays hidden and preserved intact alongside untouched workflow sibling
    assertNoCodecCountersVisible(container)
    expect(decodeLex(latestDoc.rawSnapshot)['specVersion']).toBe('2')
    expect(
      JSON.stringify(
        (decodeLex(latestDoc.rawSnapshot)['statements'] as Record<string, unknown>[])[6],
      ),
    ).toBe(origWorkflowJson)

    assertFallbackAndReadOnly()
  })

  it('AT2: opens the 14-type searchable Add statement palette and inserts every native type into lexDefinition.statements preserving unsupported siblings byte-for-byte', () => {
    const emitted: WirePatch[][] = []
    let latestDoc = parseLexDoc(makeSample23Raw())
    const origWorkflowJson = JSON.stringify(UNSUPPORTED_WORKFLOW)

    const { container, flush } = mount(
      <EditorHarness
        initial={latestDoc}
        viaPanel={false}
        provideOnPatchWire={true}
        onPatches={(patches, next) => {
          emitted.push([...patches])
          latestDoc = next
        }}
      />,
    )

    // Opening Add statement displays all 14 native statement types
    findButton(container, 'Add statement')!.click()
    flush()
    const palette = container.querySelector<HTMLElement>('[data-lex-statement-palette]')
    expect(palette).not.toBeNull()
    expect(palette!.querySelectorAll('[role="option"]')).toHaveLength(14)

    // Close and loop through all 14 native types: open, filter, select, verify insertion & preservation
    findButton(container, 'Add statement')!.click()
    flush()

    const initialCount = (decodeLex(latestDoc.rawSnapshot)['statements'] as unknown[]).length
    let expectedMaxId = Number(decodeLex(latestDoc.rawSnapshot)['maxControlId'])

    for (const [idx, entry] of LEX_STATEMENT_PALETTE.entries()) {
      findButton(container, 'Add statement')!.click()
      flush()
      const pal = container.querySelector<HTMLElement>('[data-lex-statement-palette]')!
      const search = pal.querySelector<HTMLInputElement>('input[type="search"]')!
      setInputValue(search, entry.label)
      flush()

      const options = Array.from(pal.querySelectorAll<HTMLElement>('[role="option"]'))
      const match = options.find((opt) => (opt.textContent ?? '').includes(entry.label))
      expect(match, `Palette should match ${entry.nativeType} (${entry.label})`).toBeDefined()
      match!.click()
      flush()

      expectedMaxId += 1
      assertAllLexJsonKeyPatches(emitted.at(-1)!)
      const decoded = decodeLex(latestDoc.rawSnapshot)
      const stmts = decoded['statements'] as Record<string, unknown>[]
      expect(stmts).toHaveLength(initialCount + idx + 1)
      expect(decoded['maxControlId']).toBe(expectedMaxId)
      expect(stmts.some((s) => s['type'] === entry.nativeType && s['id'] === expectedMaxId)).toBe(
        true,
      )
      const wf = stmts.find((s) => s['type'] === 'workflow' && s['lineNumber'] === 7)
      expect(JSON.stringify(wf)).toBe(origWorkflowJson)
    }

    assertNoCodecCountersVisible(container)
  })

  it('AT3: preserves data-lex-host declarative-drag list and Simulate Locally alongside the §6.8 4-tab outline', async () => {
    const client = createOfflineStudioClient()
    const single = await client.getSingleUdo('LEX', 'LEX_CreditExposure')
    const doc = parseLexDoc(single.metaData as Record<string, unknown>)

    const { container, flush } = mount(
      <EditorHarness initial={doc} viaPanel={false} provideOnPatchWire={false} />,
    )

    // Default Logic tab exposes both §6.8 outline/detail and declarative-drag host + local simulator
    expect(container.querySelector('[data-lex-outline-master]')).not.toBeNull()
    expect(container.querySelector('[data-lex-statement-detail]')).not.toBeNull()
    expect(container.querySelector('[data-lex-host]')).not.toBeNull()
    expect(container.querySelector('[data-lex-list="root"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-drag-id]').length).toBeGreaterThan(0)

    // Simulate Locally executes cleanly
    const simBtn = findButtonContaining(container, 'Simulate Locally')
    expect(simBtn).toBeDefined()
    simBtn!.click()
    flush()
    expect(container.textContent).toContain('16650')
    expect(container.textContent).toContain('OK')

    // Switching to Tests tab shows read-only tests notice, and switching back to Logic restores host
    findTab(container, 'Tests')!.click()
    flush()
    expect(container.textContent).toContain(
      'Saved tests are kept as saved. Editing them here arrives in a later release',
    )
    findTab(container, 'Logic')!.click()
    flush()
    expect(container.querySelector('[data-lex-host]')).not.toBeNull()
  })
})
