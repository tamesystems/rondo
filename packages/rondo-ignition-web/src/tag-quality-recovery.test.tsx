// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'

import type { StackSpec } from '@tamesystems/rondo-stacks'

import { IgnitionStackHost, type E1StackPlayerProps } from './index.ts'

beforeAll(() => {
  const desc = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
  const originalInsertRule = desc?.value as
    | ((this: CSSStyleSheet, rule: string, index?: number) => number)
    | undefined
  CSSStyleSheet.prototype.insertRule = function patchedInsertRule(
    rule: string,
    index?: number,
  ): number {
    try {
      return originalInsertRule ? originalInsertRule.call(this, rule, index) : 0
    } catch {
      return 0
    }
  }
})

afterEach(() => {
  document.body.innerHTML = ''
})

const TAG_FAULT_BANNER = 'PLC tag quality fault — writes using affected tags are blocked'

function buildTagRecoverySpec(): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'ignition-tag-quality-recovery',
      title: 'Tag Quality Recovery',
      targets: ['ignition'],
    },
    tags: {
      scaleWeight: {
        label: 'Scale Net Weight',
        defaultPath: '[default]Line1/Scale/NetWeight',
        mode: 'read',
        dataType: 'number',
        requireGoodQuality: true,
      },
      completeAck: {
        label: 'Complete Ack',
        defaultPath: '[default]Line1/MES/CompleteAck',
        mode: 'write',
        dataType: 'boolean',
      },
    },
    orchestrations: {
      completeWo: {
        name: 'ORCH_WO_COMPLETE',
        label: 'Complete Work Order',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    initialState: {},
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            id: 'facts',
            kind: 'facts',
            items: [
              { label: 'Scale Weight', value: { $tag: 'scaleWeight' } },
              { label: 'Tag Quality', value: { $tagQuality: 'scaleWeight' } },
            ],
          },
          {
            id: 'actions',
            kind: 'actions',
            buttons: [
              {
                id: 'btn-complete',
                label: 'Post Completion',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'completeWo',
                    confirm: true,
                    inputs: { ScaleWeight: { $tag: 'scaleWeight' } },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

const gatewayFetch: typeof fetch = async (input) => {
  let url: string
  if (typeof input === 'string') {
    url = input
  } else {
    url = input instanceof URL ? input.href : input.url
  }
  if (url.includes('/locks/')) {
    return new Response(
      JSON.stringify({ acquired: true, ownerId: 'smoke-owner', fenceToken: 'smoke-fence' }),
      { status: 200 },
    )
  }
  if (url.includes('/stations/') && url.endsWith('/fence')) {
    return new Response(
      JSON.stringify({ stationKey: 'line-01', sessionId: 'sess-1', generation: 1, updatedAtMs: 1 }),
      { status: 200 },
    )
  }
  if (url.includes('/checkpoints/')) {
    return url.includes('?prefix=')
      ? new Response(JSON.stringify({ entries: [], dispatches: [] }), { status: 200 })
      : new Response(JSON.stringify({ error: 'NOT_FOUND' }), { status: 404 })
  }
  return new Response('', { status: 404 })
}

describe('Perspective tag quality recovery', () => {
  it('clears the PLC tag quality fault banner when quality returns to Good after an operator interaction', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const baseProps: E1StackPlayerProps = {
      mode: 'baked',
      bakedSpec: buildTagRecoverySpec(),
      viewport: 'hmi',
      stationKey: 'line-01',
      user: { userId: 'HMI_OP', environment: 'JPD920' },
      gatewayConnected: true,
      tagInputs: { scaleWeight: { value: 1420.5, quality: 'Good' } },
      fetch: gatewayFetch,
    }

    root.render(<IgnitionStackHost playerProps={baseProps} />)
    root.flush()
    expect(container.textContent).toContain('1420.5')
    expect(container.textContent).not.toContain(TAG_FAULT_BANNER)

    root.render(
      <IgnitionStackHost
        playerProps={{
          ...baseProps,
          tagInputs: { scaleWeight: { value: 1420.5, quality: 'Bad_Stale' } },
        }}
      />,
    )
    root.flush()
    expect(container.textContent).toContain(TAG_FAULT_BANNER)

    const postButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Post Completion'),
    )
    expect(postButton).toBeDefined()
    postButton?.click()
    root.flush()
    await new Promise((resolve) => setTimeout(resolve, 20))
    root.flush()
    expect(container.textContent).toContain('Confirm Complete Work Order?')

    root.render(<IgnitionStackHost playerProps={baseProps} />)
    root.flush()
    await new Promise((resolve) => setTimeout(resolve, 20))
    root.flush()

    expect(container.textContent).not.toContain(TAG_FAULT_BANNER)
    expect(container.querySelector('[data-hmi-tag="scaleWeight"]')?.textContent).toContain('GOOD')
    root.dispose()
    container.remove()
  })
})

it.each([{ value: 125.5 }, 125.5])(
  'blocks confirmed mutations for %j until Perspective supplies Good quality',
  async (scaleWeight) => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    let invokes = 0
    const props: E1StackPlayerProps = {
      mode: 'baked',
      bakedSpec: buildTagRecoverySpec(),
      viewport: 'hmi',
      stationKey: 'line-01',
      user: { userId: 'HMI_OP', environment: 'JPD920' },
      gatewayConnected: true,
      tagInputs: { scaleWeight },
      fetch: async (input, init) => {
        const url = input instanceof Request ? input.url : String(input)
        if (url.endsWith('/ais/invoke')) {
          invokes++
          return Response.json({ jde__status: 'SUCCESS' })
        }
        if (url.includes('/checkpoints/') && init?.method === 'PUT') {
          return Response.json({ ok: true })
        }
        return gatewayFetch(input, init)
      },
    }
    const click = async (label: string) => {
      const button = await vi.waitFor(() => {
        root.flush()
        const match = Array.from(container.querySelectorAll('button')).find(
          (item) => item.textContent?.trim() === label,
        )
        expect(match, container.textContent ?? '').toBeDefined()
        return match
      })
      button?.click()
    }
    try {
      root.render(<IgnitionStackHost playerProps={props} />)
      root.flush()
      await click('Post Completion')
      await click('Complete Work Order')
      await vi.waitFor(() => {
        root.flush()
        expect(container.textContent).toContain('PLC tag quality fault — write blocked')
      })
      expect(invokes).toBe(0)
      root.render(
        <IgnitionStackHost
          playerProps={{ ...props, tagInputs: { scaleWeight: { value: 125.5, quality: 'Good' } } }}
        />,
      )
      root.flush()
      await click('Post Completion')
      await click('Complete Work Order')
      await vi.waitFor(() => expect(invokes).toBe(1))
    } finally {
      root.dispose()
    }
  },
)
