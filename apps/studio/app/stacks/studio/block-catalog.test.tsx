// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { STACK_BLOCK_KINDS, type StackBlock, type StackSpec } from '@tamesystems/rondo-stacks'
import type { EnterpriseOne } from '@tamesystems/rondo-host'

import { BLOCK_CATALOG, BLOCK_PICKER_OPTIONS } from './block-catalog.ts'
import { VisualStudio } from './VisualStudio.tsx'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
const insertRuleDesc = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
const originalInsertRule = insertRuleDesc?.value as
  | ((this: CSSStyleSheet, rule: string, index?: number) => number)
  | undefined
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return originalInsertRule ? originalInsertRule.call(this, rule, index) : 0
  } catch {
    return 0
  }
}

function testEnterpriseOne(): EnterpriseOne {
  const { client } = createFakeOrchestrationClient(() => ({}))
  return { client, user: { userId: 'CATALOG_TEST', environment: 'JDV920' } }
}

function editorSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'catalog-test', title: 'Catalog Test' },
    initialCard: 'main',
    initialState: {},
    orchestrations: {},
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [{ kind: 'banner', id: 'existing-banner', tone: 'info', message: 'Hello' }],
      },
    ],
  }
}

function clickTextButton(container: HTMLElement, text: string): void {
  const button = [...container.querySelectorAll('button')].find((candidate) =>
    candidate.textContent?.includes(text),
  )
  if (!button) {
    throw new Error(`Button containing "${text}" not found`)
  }
  button.click()
}

let host: HTMLDivElement | undefined
let root: ReturnType<typeof createRoot> | undefined

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
})

afterEach(() => {
  root?.dispose()
  host?.remove()
  host = undefined
  root = undefined
  document.body.innerHTML = ''
})

describe('R11.7 Studio block catalog', () => {
  it('offers every block kind in the picker or gives its hidden reason', () => {
    root = createRoot(host!)
    root.render(
      <VisualStudio spec={editorSpec()} enterpriseOne={testEnterpriseOne()} onChange={() => {}} />,
    )
    root.flush()
    clickTextButton(host!, '+ Add block')
    root.flush()

    const picker = host!.querySelector('[role="dialog"]') ?? host!
    const offeredKinds = new Set(BLOCK_PICKER_OPTIONS.map((option) => option.kind))
    for (const kind of STACK_BLOCK_KINDS) {
      const entry = BLOCK_CATALOG[kind]
      if (entry.picker === true) {
        expect(entry.hiddenReason).toBeUndefined()
        expect(offeredKinds.has(kind)).toBe(true)
        const option = BLOCK_PICKER_OPTIONS.find((candidate) => candidate.kind === kind)
        expect(option?.label).toBe(entry.label)
        const visible = [...picker.querySelectorAll('button')].some((button) =>
          button.textContent?.includes(entry.label),
        )
        expect(visible).toBe(true)
      } else {
        expect(entry.hiddenReason.trim().length).toBeGreaterThan(0)
        expect(offeredKinds.has(kind)).toBe(false)
      }
    }
    const tabKinds: readonly StackBlock['kind'][] = ['tabs']
    expect(tabKinds.every((kind) => offeredKinds.has(kind))).toBe(true)
  })

  it('inserts Tabs through the real Add a block picker UI', () => {
    const onChange = vi.fn<(spec: StackSpec) => void>()
    root = createRoot(host!)
    root.render(
      <VisualStudio spec={editorSpec()} enterpriseOne={testEnterpriseOne()} onChange={onChange} />,
    )
    root.flush()

    clickTextButton(host!, '+ Add block')
    root.flush()

    const picker = host!.querySelector('[role="dialog"]') ?? host!
    const tabsButton = [...picker.querySelectorAll('button')].find((candidate) =>
      candidate.textContent?.includes('Tabs'),
    )
    expect(tabsButton).toBeDefined()
    tabsButton!.click()
    root.flush()

    expect(onChange).toHaveBeenCalled()
    const nextSpec = onChange.mock.calls[onChange.mock.calls.length - 1]![0]
    const blocks = nextSpec.cards[0]!.blocks
    const inserted = blocks.find((block) => block.kind === 'tabs')
    expect(inserted).toBeDefined()
    if (inserted?.kind === 'tabs') {
      expect(inserted.tabs.length).toBeGreaterThan(0)
    }
  })
})
