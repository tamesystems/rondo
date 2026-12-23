// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type {
  EnterpriseOne,
  OrchestrationClient,
  OrchestrationDispatchOptions,
} from '@tamesystems/rondo-host'
import type { OrchestrationBinding, StackSpec } from '@tamesystems/rondo-stacks'

import { DiscoverPanel } from './DiscoverPanel.tsx'
import { OrchestrationTestPanel } from './studio/OrchestrationTestPanel.tsx'

const origInsertRule = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
  ?.value as ((rule: string, index?: number) => number) | undefined
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return origInsertRule ? Reflect.apply(origInsertRule, this, [rule, index]) : 0
  } catch {
    return 0
  }
}

async function flushUi(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

function clickButton(container: HTMLElement, textIncludes: string): void {
  const btn = [...container.querySelectorAll('button')].find((el) =>
    el.textContent?.includes(textIncludes),
  )
  if (!btn) {
    throw new Error(`Button containing "${textIncludes}" not found`)
  }
  btn.click()
}

function createBarrierEnforcedReadClient(reply: unknown) {
  const calls: {
    readonly name: string
    readonly payload: unknown
    readonly options: OrchestrationDispatchOptions | undefined
  }[] = []
  const client: OrchestrationClient = {
    supportsDispatchBarrier: true,
    invoke: vi.fn(
      async (name: string, payload: unknown, options?: OrchestrationDispatchOptions) => {
        calls.push({ name, payload, options })
        if (options?.mode !== 'read') {
          throw new Error('Refused raw invoke without read-only port mode')
        }
        return reply
      },
    ),
  }
  return { client, calls }
}

const TEST_SPEC: StackSpec = {
  version: 1,
  meta: { id: 's2-ro-test', title: 'S2 Read Only Test', targets: ['e1'] },
  initialState: {},
  initialCard: 'main',
  orchestrations: {
    heldOrders: {
      name: 'ORCH_HELD_ORDERS',
      label: 'Held Orders',
      mode: 'query',
      inputFormat: 'inputs',
    },
    releaseHold: {
      name: 'ORCH_RELEASE_HOLD',
      label: 'Release Hold',
      mode: 'mutation',
      inputFormat: 'inputs',
    },
  },
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

describe('Wave S2 R10.1 Studio read-only port routing', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('DiscoverPanel routes live master-detail test call through toReadOnlyClient with mode=read', async () => {
    const { client, calls } = createBarrierEnforcedReadClient({
      rowset: [{ F4201_DOCO: '880412', F4201_OTOT: 14850 }],
    })
    const onCreateStack = vi.fn()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<DiscoverPanel client={client} onCreateStack={onCreateStack} />)
    root.flush()

    // Switch to the JD Edwards tab where the live Master-Detail builder lives.
    clickButton(host, 'From JDE Data / Orchestration')
    root.flush()
    clickButton(host, 'Test live call & build 2-card app')
    await flushUi()
    root.flush()

    expect(calls).toHaveLength(1)
    expect(calls[0]?.name).toBe('DEMO_ORCH_HELD_ORDERS_GET')
    expect(calls[0]?.options).toEqual({ mode: 'read' })
    expect(onCreateStack).toHaveBeenCalledTimes(1)
    root.dispose()
  })

  it('OrchestrationTestPanel routes live query lookup through toReadOnlyClient and blocks mutation bindings', async () => {
    const { client, calls } = createBarrierEnforcedReadClient({
      rowset: [{ F4201_DOCO: '900100', F4201_MCU: '00030' }],
    })
    const enterpriseOne: EnterpriseOne = {
      user: { userId: 'STUDIO1', environment: 'JDV920' },
      client,
    }
    const queryBinding = TEST_SPEC.orchestrations['heldOrders'] as OrchestrationBinding
    const mutationBinding = TEST_SPEC.orchestrations['releaseHold'] as OrchestrationBinding

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(
      <OrchestrationTestPanel
        bindingKey="heldOrders"
        binding={queryBinding}
        activeCardId="main"
        spec={TEST_SPEC}
        enterpriseOne={enterpriseOne}
        onPatch={vi.fn()}
      />,
    )
    root.flush()

    clickButton(host, 'Test lookup')
    await flushUi()
    root.flush()

    expect(calls).toHaveLength(1)
    expect(calls[0]?.name).toBe('ORCH_HELD_ORDERS')
    expect(calls[0]?.options).toEqual({ mode: 'read' })
    expect(host.textContent).toContain('F4201_DOCO')

    // Negative control: mutation binding does not render a live test button and triggers 0 calls.
    root.render(
      <OrchestrationTestPanel
        bindingKey="releaseHold"
        binding={mutationBinding}
        activeCardId="main"
        spec={TEST_SPEC}
        enterpriseOne={enterpriseOne}
        onPatch={vi.fn()}
      />,
    )
    root.flush()
    const liveButtons = [...host.querySelectorAll('button')].filter((el) =>
      el.textContent?.includes('Test lookup'),
    )
    expect(liveButtons).toHaveLength(0)
    expect(calls).toHaveLength(1)
    root.dispose()
  })
})
