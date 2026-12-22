// @vitest-environment happy-dom

import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import { StackRenderer, type StackSpec } from './index.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

afterEach(() => {
  document.body.innerHTML = ''
})

function rawResponseSpec(initialState: Readonly<Record<string, unknown>>): StackSpec {
  return {
    version: 1,
    meta: { id: 'r11-3-raw-response', title: 'Raw response' },
    orchestrations: {},
    initialState,
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          { kind: 'rawResponse', id: 'raw-reply', label: 'Reply details', valuePath: 'reply' },
        ],
      },
    ],
  }
}

async function renderRawResponse(initialState: Readonly<Record<string, unknown>>): Promise<{
  readonly container: HTMLElement
  readonly text: () => string
  readonly dispose: () => void
}> {
  const { client } = createFakeOrchestrationClient(() => ({}))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(
    <StackRenderer
      effectMode="live"
      spec={rawResponseSpec(initialState)}
      runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
      enterpriseOne={{ user: { userId: 'OP1', environment: 'JDV920' }, client }}
    />,
  )
  root.flush()
  await new Promise((resolve) => setTimeout(resolve, 0))
  root.flush()
  return {
    container,
    text: () => container.textContent ?? '',
    dispose: () => {
      root.dispose()
      container.remove()
    },
  }
}

describe('R11.3 rawResponse availability on web', () => {
  it('shows the shared unavailable message for a missing value instead of an empty object', async () => {
    const view = await renderRawResponse({})
    expect(view.text()).toContain('Raw response unavailable.')
    expect(view.text()).not.toContain('{}')
    view.dispose()
  })

  it('still shows a real empty object', async () => {
    const view = await renderRawResponse({ reply: {} })
    expect(view.text()).toContain('{}')
    expect(view.text()).not.toContain('Raw response unavailable.')
    view.dispose()
  })

  it('still shows a real object as JSON', async () => {
    const view = await renderRawResponse({
      reply: { jde__status: 'SUCCESS', lines: [{ order: '240118' }] },
    })
    expect(view.text()).toContain('"jde__status": "SUCCESS"')
    expect(view.text()).toContain('"order": "240118"')
    view.dispose()
  })
})
