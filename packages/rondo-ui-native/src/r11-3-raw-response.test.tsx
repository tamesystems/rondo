/** @jsxImportSource react */
import { act } from 'react'
import { createRoot, type Root } from 'test-renderer'
import { describe, expect, it } from 'vite-plus/test'

import { type StackSpec } from '@tamesystems/rondo-stacks/core'

import { NativeStackRenderer, NativeThemeProvider } from './index.ts'
import { createMemoryStackRuntimeEnv } from '@tamesystems/rondo-stacks/testing'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function collectText(root: Root): string {
  const out: string[] = []
  const visit = (node: unknown): void => {
    if (typeof node === 'string' || typeof node === 'number') {
      out.push(String(node))
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item)
      }
      return
    }
    if (node !== null && typeof node === 'object' && 'children' in node) {
      visit((node as { children?: unknown }).children)
    }
  }
  visit(root.container.toJSON())
  return out.join(' ')
}

function rawResponseSpec(initialState: Readonly<Record<string, unknown>>): StackSpec {
  return {
    version: 1,
    meta: { id: 'r11-3-raw-response', title: 'Raw response', targets: ['android'] },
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
  readonly text: () => string
  readonly dispose: () => void
}> {
  const root = createRoot({ textComponentTypes: ['Text'] })
  await act(async () => {
    root.render(
      <NativeThemeProvider>
        <NativeStackRenderer
          enterpriseOne={{
            user: { userId: 'WHOP1', environment: 'JPD920' },
            client: { invoke: async () => ({}) },
          }}
          runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
          spec={rawResponseSpec(initialState)}
        />
      </NativeThemeProvider>,
    )
    await Promise.resolve()
    await Promise.resolve()
  })
  return {
    text: () => collectText(root),
    dispose: () => {
      act(() => {
        root.unmount()
      })
    },
  }
}

describe('R11.3 rawResponse availability on native', () => {
  it('shows the shared unavailable message for a missing value instead of nothing', async () => {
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
