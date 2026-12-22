// @vitest-environment happy-dom
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createRoot } from 'remix/component'
import { afterEach, beforeAll, describe, expect, it } from 'vite-plus/test'

import { StackSession, type StackSpec, type StackTagBridge, type TagWriteResult } from './core.ts'
import { StackRenderer } from './StackRenderer.tsx'
import { createMemoryStackRuntimeEnv } from './testing.ts'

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

const spec: StackSpec = {
  version: 1,
  meta: { id: 'r9c-tag-ui', title: 'R9C Tag UI', targets: ['ignition'] },
  tags: {
    completeAck: {
      label: 'PLC Completion Ack',
      defaultPath: '[default]Line1/MES/CompleteAck',
      mode: 'write',
      dataType: 'boolean',
    },
  },
  orchestrations: {},
  initialState: {},
  initialCard: 'main',
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

const e1: EnterpriseOne = {
  user: { userId: 'OP01', environment: 'JPD920', role: '*ALL' },
  client: {
    async invoke() {
      return { jde__status: 'SUCCESS' }
    },
  },
}

const uncertainBridge: StackTagBridge = {
  getSnapshot: () => ({}),
  subscribe: () => () => {},
  writeTag: (): TagWriteResult => ({
    status: 'uncertain',
    message: 'Ignition Gateway did not answer.',
  }),
}

describe('R9-C tag write recovery UI', () => {
  it('shows tag-specific recovery instructions and never reports the unconfirmed write as success', async () => {
    const journalStore = createMemoryJournalStore({ durability: 'strict' })
    const env = {
      ...createMemoryStackRuntimeEnv('r9c-ui', {
        mutationDurability: 'accept-best-effort',
        effectMode: 'live',
      }),
      targetIdentity: 'ignition:/data/e1-stacks|default|line-01',
      tagBridge: uncertainBridge,
      journalStore,
    }
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)
    await session.runActions([{ type: 'writeTag', tag: 'completeAck', value: true }])
    expect(session.snapshot.pendingReconcile).toBeDefined()
    session.dispose()

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(<StackRenderer effectMode="live" spec={spec} enterpriseOne={e1} runtimeEnv={env} />)
    root.flush()
    await new Promise((resolve) => setTimeout(resolve, 30))
    root.flush()

    expect(container.textContent).toContain(
      'Confirm "Write PLC Tag (PLC Completion Ack)" in Ignition before continuing',
    )
    expect(container.textContent).toContain('Verify the PLC tag value in Ignition or at the PLC')
    expect(container.textContent).not.toContain('Wrote true')
    root.dispose()
  })
})
