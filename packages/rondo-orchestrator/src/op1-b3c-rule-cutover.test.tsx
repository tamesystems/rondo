// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender } from '@tamesystems/rondo-ui'

import {
  ComponentEditorPanel,
  type ComponentEditorPanelProps,
  type EditableComponentCodecDocument,
} from './ComponentEditorPanel.tsx'
import { applyWirePatches, parseComponentDocument, type WirePatch } from './component-codecs.ts'
import type { ScriptRuntimeAvailability } from './component-editor-primitives.tsx'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import {
  patchInsertRuleCondition,
  patchRuleConditionValue1,
  patchRuleConditionValue2,
  patchRuleMatchType,
  patchRuleScriptLanguage,
  readRuleEditorModel,
} from './rule-editor-model.ts'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioReadClient } from './studio-client.ts'
import type { UdoCatalogItem } from './udo-catalog.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

function sample15Snapshot(): Record<string, unknown> {
  return {
    name: 'RULE_CreditCheck',
    omwObjectName: 'RULE_15JDE',
    shortDesc: 'Check credit limit',
    productCode: '42',
    matchType: 'MATCH_ALL',
    scriptLanguage: 'groovy',
    studioVersion: '9.2.26.2',
    vendorCustomTag: 'keep-me',
    conditions: [
      {
        operator: '>',
        type: 'Numeric',
        value1: { value: 'OrderAmount' },
        value2: { literalValue: true, type: 'Numeric', value: '10000' },
      },
    ],
  }
}

function scriptRuleSnapshot(): Record<string, unknown> {
  return {
    name: 'RULE_ScriptCheck',
    omwObjectName: 'RULE_SCRIPT1',
    customGroovy: true,
    scriptLanguage: 'groovy',
    groovyMethod: 'return true',
    attributesToSet: [{ name: 'in1', input: 'Var1', defaultValue: { value: '0' } }],
  }
}

function assertNoShadowKeys(doc: Readonly<Record<string, unknown>>): void {
  expect(Object.hasOwn(doc, 'scriptBody'), 'unexpected shadow scriptBody key').toBe(false)
  expect(Object.hasOwn(doc, 'groovy'), 'unexpected shadow groovy key').toBe(false)
  const conditions = doc['conditions']
  if (Array.isArray(conditions)) {
    for (const [idx, item] of conditions.entries()) {
      if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>
        expect(Object.hasOwn(rec, 'left'), `unexpected flat left on conditions[${idx}]`).toBe(false)
        expect(Object.hasOwn(rec, 'right'), `unexpected flat right on conditions[${idx}]`).toBe(
          false,
        )
        expect(Object.hasOwn(rec, 'literal'), `unexpected flat literal on conditions[${idx}]`).toBe(
          false,
        )
      }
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
    settle: async (ms = 35) => {
      await new Promise((r) => setTimeout(r, ms))
      root.flush()
    },
  }
}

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

function parseRuleDoc(snapshot: Readonly<Record<string, unknown>>, fallbackName: string) {
  const parsed = parseComponentDocument('rule', snapshot, fallbackName)
  if (parsed.kind !== 'rule') {
    throw new Error('Expected rule document')
  }
  return parsed
}

interface PanelHarnessProps {
  readonly initial: Record<string, unknown>
  readonly studioClient: StudioReadClient
  readonly mode: 'patchWire' | 'fallbackOnChange'
  readonly readOnly?: boolean | undefined
  readonly scriptRuntimeAvailability?: ScriptRuntimeAvailability | undefined
  readonly onPatches?: ((patches: readonly WirePatch[]) => void) | undefined
  readonly onDocChange?: ((next: EditableComponentCodecDocument) => void) | undefined
}

function PanelHarness(handle: Handle<PanelHarnessProps>) {
  const initialName = handle.props.initial['name']
  let doc: EditableComponentCodecDocument = parseRuleDoc(
    handle.props.initial,
    typeof initialName === 'string' ? initialName : 'RULE_TEST',
  )
  return () => {
    const p = handle.props
    const props: ComponentEditorPanelProps = {
      doc,
      studioClient: p.studioClient,
      environment: 'JDV920',
      readOnly: p.readOnly,
      scriptRuntimeAvailability: p.scriptRuntimeAvailability,
      onChange: (next) => {
        doc = next
        p.onDocChange?.(next)
        requestRender(handle)
      },
      ...(p.mode === 'patchWire'
        ? {
            onPatchWire: (patches) => {
              p.onPatches?.(patches)
              doc = parseRuleDoc(applyWirePatches(doc.rawSnapshot, patches), doc.name)
              requestRender(handle)
            },
          }
        : {}),
      captureEditTicket: () => ({
        sessionId: 1,
        docLoadId: 1,
        family: 'rule',
        omwObjectName: doc.name,
        revision: 0,
      }),
      isEditTicketCurrent: () => true,
      commitComponentEditWithTicket: () => 'applied',
    }
    return <ComponentEditorPanel {...props} />
  }
}

describe('op1-b3c-rule-cutover', () => {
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

  it('AT1: ComponentEditorPanel renders RuleEditor directly for Sample 15 with single surface, WirePatch[] via onPatchWire, onChange fallback, zero shadow keys, and zero legacy code', async () => {
    const client = createOfflineStudioClient()

    // 1. Sample 15 with onPatchWire supplied: emits surgical WirePatch[] without calling onChange.
    const sample15Initial = sample15Snapshot()
    const emittedPatches: Array<readonly WirePatch[]> = []
    const onChangeSpy = vi.fn()
    const patched = mount(
      <PanelHarness
        initial={sample15Initial}
        studioClient={client}
        mode="patchWire"
        onPatches={(ps) => emittedPatches.push(ps)}
        onDocChange={onChangeSpy}
      />,
    )
    await patched.settle()

    // Single [data-component-editor-surface] (no double surface wrapping) and zero legacy UI text.
    expect(patched.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(patched.container.querySelector('[data-rule-conditions]')).not.toBeNull()
    expect(patched.container.textContent).not.toContain('Rule Predicates')
    expect(patched.container.textContent).not.toContain('Use Custom Groovy Script')

    // Expand Condition 1 and edit First value + Second value.
    const row1Btn = findButtonContaining(patched.container, 'OrderAmount > 10000')
    expect(row1Btn).toBeDefined()
    row1Btn!.click()
    await patched.settle()

    const firstValue = findControlByLabel<HTMLInputElement>(patched.container, 'First value')
    expect(firstValue?.value).toBe('OrderAmount')
    setInputValue(firstValue!, 'CreditTotal')
    await patched.settle()
    expect(emittedPatches.at(-1)).toEqual(
      patchRuleConditionValue1(sample15Initial, 0, 'CreditTotal'),
    )
    expect(onChangeSpy).not.toHaveBeenCalled()

    const afterV1 = applyWirePatches(sample15Initial, emittedPatches.at(-1)!)
    assertNoShadowKeys(afterV1)
    expect(afterV1['vendorCustomTag']).toBe('keep-me')

    const secondValue = findControlByLabel<HTMLInputElement>(patched.container, 'Second value')
    expect(secondValue?.value).toBe('10000')
    setInputValue(secondValue!, '25000')
    await patched.settle()
    expect(emittedPatches.at(-1)).toEqual(patchRuleConditionValue2(afterV1, 0, '25000'))
    expect(onChangeSpy).not.toHaveBeenCalled()

    const afterV2 = applyWirePatches(afterV1, emittedPatches.at(-1)!)
    assertNoShadowKeys(afterV2)

    // Switch Match all -> Match any and insert a new condition.
    findButton(patched.container, 'Match any')!.click()
    await patched.settle()
    expect(emittedPatches.at(-1)).toEqual(patchRuleMatchType(afterV2, 'MATCH_ANY'))
    expect(onChangeSpy).not.toHaveBeenCalled()

    const afterMatch = applyWirePatches(afterV2, emittedPatches.at(-1)!)
    findButton(patched.container, 'Add condition')!.click()
    await patched.settle()
    expect(emittedPatches.at(-1)).toEqual(patchInsertRuleCondition(afterMatch))
    expect(onChangeSpy).not.toHaveBeenCalled()
    assertNoShadowKeys(applyWirePatches(afterMatch, emittedPatches.at(-1)!))

    // 2. Sample 15 with onPatchWire omitted: falls back to applyWirePatches + parseComponentDocument + onChange.
    const fallbackDocs: EditableComponentCodecDocument[] = []
    const fallback = mount(
      <PanelHarness
        initial={sample15Snapshot()}
        studioClient={client}
        mode="fallbackOnChange"
        onDocChange={(next) => fallbackDocs.push(next)}
      />,
    )
    await fallback.settle()
    expect(fallback.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    findButtonContaining(fallback.container, 'OrderAmount > 10000')!.click()
    await fallback.settle()

    const fbFirst = findControlByLabel<HTMLInputElement>(fallback.container, 'First value')
    expect(fbFirst?.value).toBe('OrderAmount')
    setInputValue(fbFirst!, 'FallbackTotal')
    await fallback.settle()

    expect(fallbackDocs.length).toBeGreaterThanOrEqual(1)
    const fbNext = fallbackDocs.at(-1)!
    expect(fbNext.kind).toBe('rule')
    expect(readRuleEditorModel(fbNext.rawSnapshot).conditions[0]?.value1).toBe('FallbackTotal')
    expect(fbNext.rawSnapshot['vendorCustomTag']).toBe('keep-me')
    assertNoShadowKeys(fbNext.rawSnapshot)

    // 3. Script mode forwards scriptRuntimeAvailability to RuleEditor and patches scriptLanguage.
    const runtimeAvail: ScriptRuntimeAvailability = { status: 'known', installed: ['jython'] }
    const scriptPatches: Array<readonly WirePatch[]> = []
    const scriptInitial = scriptRuleSnapshot()
    const scriptView = mount(
      <PanelHarness
        initial={scriptInitial}
        studioClient={client}
        mode="patchWire"
        scriptRuntimeAvailability={runtimeAvail}
        onPatches={(ps) => scriptPatches.push(ps)}
      />,
    )
    await scriptView.settle()
    expect(scriptView.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(scriptView.container.querySelector('[data-rule-script]')).not.toBeNull()
    expect(scriptView.container.textContent).toContain('Groovy is not installed on this server')

    const langSelect = findControlByLabel<HTMLSelectElement>(scriptView.container, 'Language')
    expect(langSelect?.value).toBe('groovy')
    setSelectValue(langSelect!, 'jython')
    await scriptView.settle()
    expect(scriptPatches.at(-1)).toEqual(patchRuleScriptLanguage(scriptInitial, 'jython'))
    assertNoShadowKeys(applyWirePatches(scriptInitial, scriptPatches.at(-1)!))

    // 4. readOnly propagates cleanly to RuleEditor.
    const readOnlyView = mount(
      <PanelHarness
        initial={sample15Snapshot()}
        studioClient={client}
        mode="patchWire"
        readOnly={true}
      />,
    )
    await readOnlyView.settle()
    expect(readOnlyView.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(
      1,
    )
    expect(readOnlyView.container.textContent).toContain('Reserve this component to make changes')
    expect(findButton(readOnlyView.container, 'Add condition')).toBeUndefined()

    // 5. ComponentEditorPanel.tsx contains zero legacy inline rule editor code.
    const source = readFileSync(resolve(import.meta.dirname, 'ComponentEditorPanel.tsx'), 'utf8')
    expect(source).not.toContain('renderRuleEditor')
    expect(source).not.toContain('defaultGroovyRuleScript')
    expect(source).not.toContain('Rule Predicates')
    expect(source).not.toContain('Custom Groovy Rule')
    expect(source).not.toContain('JDE_GROOVY_SNIPPETS')
    expect(source).not.toContain('codec-rule-groovy')
    expect(source).not.toContain('codec-rule-match')
  })

  it('AT2: OrchestratorStudio renders RuleEditor inside ComponentEditorPanel for Sample 15 without double surface wrapping and commits WirePatch[] edits', async () => {
    const base = createOfflineStudioClient()
    const sample15Item: UdoCatalogItem = {
      componentId: 'rule',
      udoType: 'RULE',
      udoSubtype: 'RULE',
      omwObjectName: 'RULE_15JDE',
      name: 'RULE_CreditCheck',
      description: 'Check credit limit',
      productCode: '42',
      group: 'Shared',
      lifecycle: 'shared',
    }
    const studioClient: StudioReadClient = {
      ...base,
      listComponentTree: async (componentId) =>
        componentId === 'rule' ? [sample15Item] : base.listComponentTree(componentId),
      getSingleUdo: async (udoType, omwObjectName) =>
        omwObjectName === 'RULE_15JDE'
          ? {
              omwObjectName: 'RULE_15JDE',
              name: 'RULE_CreditCheck',
              udoType,
              description: 'Check credit limit',
              productCode: '42',
              lifecycle: 'shared',
              metaData: sample15Snapshot(),
              rawEnvelope: {},
            }
          : base.getSingleUdo(udoType, omwObjectName),
    }

    const { container, settle } = mount(<OrchestratorStudio studioClient={studioClient} />)
    await settle()

    const select = container.querySelector<HTMLSelectElement>('#orch-component-type')
    expect(select).not.toBeNull()
    select!.value = 'rule'
    select!.dispatchEvent(new Event('change', { bubbles: true }))
    await settle(60)

    // RuleEditor renders directly inside OrchestratorStudio with a single 5-band surface.
    expect(container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(container.querySelector('[data-rule-conditions]')).not.toBeNull()
    expect(container.textContent).not.toContain('Rule Predicates')

    // Sample 15 condition sentence renders and editing commits through OrchestratorStudio.
    const row1 = findButtonContaining(container, 'OrderAmount > 10000')
    expect(row1).toBeDefined()
    findButton(container, 'Add condition')!.click()
    await settle()
    expect(findButtonContaining(container, 'Empty condition')).toBeDefined()
  })
})
