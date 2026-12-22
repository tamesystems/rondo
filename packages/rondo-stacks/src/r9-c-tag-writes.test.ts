import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it } from 'vite-plus/test'

import {
  mutationCheckpointTokenOf,
  StackSession,
  type StackRuntimeEnv,
  type StackSpec,
  type StackTagBridge,
  type TagWriteResult,
} from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

// R9 backlog items 9 & 10 (M1, M2): PLC tag writes through Ignition Gateway must report success
// only after positive Gateway acknowledgement, and must claim durably before dispatch so an
// unknown outcome blocks repeats until reconciled.

function buildTagWriteSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r9c-tag-writes', title: 'R9C Tag Writes', targets: ['ignition'] },
    tags: {
      completeAck: {
        label: 'PLC Completion Ack',
        defaultPath: '[default]Line1/MES/CompleteAck',
        mode: 'write',
        dataType: 'boolean',
      },
      diverter: {
        label: 'Reject Diverter',
        defaultPath: '[default]Line1/MES/RejectDiverter',
        mode: 'write',
        dataType: 'boolean',
      },
    },
    orchestrations: {},
    initialState: {},
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

function fakeEnterpriseOne(): EnterpriseOne {
  return {
    user: { userId: 'OP01', environment: 'JPD920', role: '*ALL' },
    client: {
      async invoke() {
        return { jde__status: 'SUCCESS' }
      },
    },
  }
}

function scriptedTagBridge(initial: () => TagWriteResult): {
  readonly bridge: StackTagBridge
  readonly calls: { readonly tagKey: string; readonly value: unknown }[]
} {
  const calls: { readonly tagKey: string; readonly value: unknown }[] = []
  const bridge: StackTagBridge = {
    getSnapshot: () => ({}),
    subscribe: () => () => {},
    writeTag: (tagKey: string, value: unknown) => {
      calls.push({ tagKey, value })
      return initial()
    },
  }
  return { bridge, calls }
}

function tagRuntimeEnv(options: {
  readonly bridge: StackTagBridge
  readonly journalStore?: StackRuntimeEnv['journalStore']
}): StackRuntimeEnv {
  const base = createMemoryStackRuntimeEnv('r9c-tag-frame', {
    mutationDurability: 'accept-best-effort',
    effectMode: 'live',
  })
  return {
    ...base,
    targetIdentity: 'ignition:/data/e1-stacks|default|line-01',
    tagBridge: options.bridge,
    ...(options.journalStore !== undefined ? { journalStore: options.journalStore } : {}),
  }
}

describe('R9-C tag writes (M1 truthful outcomes, M2 durable claims)', () => {
  it('reports a Gateway tag write refusal as failed, never success', async () => {
    const { bridge } = scriptedTagBridge(
      () => ({ status: 'rejected', message: 'Tag is read-only.' }) satisfies TagWriteResult,
    )
    const session = new StackSession(() => {}, tagRuntimeEnv({ bridge }))
    session.sync(buildTagWriteSpec(), fakeEnterpriseOne())

    const outcome = await session.runActions([
      { type: 'writeTag', tag: 'completeAck', value: true },
    ])

    expect(outcome).toBe('halted')
    const entry = session.snapshot.activity.find((item) => item.orchestration === 'tag:completeAck')
    expect(entry?.status).toBe('failure')
    expect(entry?.message).toContain('Tag is read-only')
    expect(session.snapshot.activity.some((item) => item.status === 'success')).toBe(false)
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    session.dispose()
  })

  it('reports a tag write with no Gateway answer as uncertain, never success or failure', async () => {
    const { bridge } = scriptedTagBridge(
      () =>
        ({
          status: 'uncertain',
          message: 'Ignition Gateway did not answer.',
        }) satisfies TagWriteResult,
    )
    const session = new StackSession(() => {}, tagRuntimeEnv({ bridge }))
    session.sync(buildTagWriteSpec(), fakeEnterpriseOne())

    const outcome = await session.runActions([
      { type: 'writeTag', tag: 'completeAck', value: true },
    ])

    expect(outcome).toBe('halted')
    const entry = session.snapshot.activity.find((item) => item.orchestration === 'tag:completeAck')
    expect(entry?.status).toBe('unknown')
    expect(entry?.status).not.toBe('success')
    expect(entry?.status).not.toBe('failure')
    expect(session.snapshot.notice?.status).toBe('unknown')
    expect(session.snapshot.pendingReconcile).toBeDefined()
    session.dispose()
  })

  it('does not resend a tag write whose bridge outcome is unknown when the operator retries', async () => {
    const { bridge, calls } = scriptedTagBridge(() => {
      throw new Error('Gateway timeout waiting for tag write result')
    })
    const session = new StackSession(() => {}, tagRuntimeEnv({ bridge }))
    session.sync(buildTagWriteSpec(), fakeEnterpriseOne())

    const first = await session.runActions([{ type: 'writeTag', tag: 'completeAck', value: true }])
    const retry = await session.runActions([{ type: 'writeTag', tag: 'completeAck', value: true }])

    expect(first).toBe('halted')
    expect(retry).toBe('halted')
    expect(calls).toHaveLength(1)
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.notice?.guidance).toContain('Verify the tag value in Ignition')
    session.dispose()
  })

  it('treats an untyped bridge throw as uncertain rather than a confirmed failure', async () => {
    const { bridge } = scriptedTagBridge(() => {
      throw new Error('Gateway socket closed while awaiting tag result')
    })
    const session = new StackSession(() => {}, tagRuntimeEnv({ bridge }))
    session.sync(buildTagWriteSpec(), fakeEnterpriseOne())

    const outcome = await session.runActions([
      { type: 'writeTag', tag: 'completeAck', value: true },
    ])

    expect(outcome).toBe('halted')
    const entry = session.snapshot.activity.find((item) => item.orchestration === 'tag:completeAck')
    expect(entry?.status).toBe('unknown')
    expect(session.snapshot.pendingReconcile).toBeDefined()
    session.dispose()
  })

  it('claims tag writes durably and blocks repeats and conflicting writes to the same tag until reconciled', async () => {
    let result: TagWriteResult = {
      status: 'uncertain',
      message: 'Ignition Gateway did not answer.',
    }
    const { bridge, calls } = scriptedTagBridge(() => result)
    const journalStore = createMemoryJournalStore({ durability: 'strict' })
    const env = tagRuntimeEnv({ bridge, journalStore })
    const spec = buildTagWriteSpec()
    const session = new StackSession(() => {}, env)
    session.sync(spec, fakeEnterpriseOne())

    const first = await session.runActions([{ type: 'writeTag', tag: 'completeAck', value: true }])
    expect(first).toBe('halted')
    expect(calls).toHaveLength(1)
    const checkpoint = session.snapshot.pendingReconcile
    expect(checkpoint).toBeDefined()
    expect(checkpoint?.label).toBe('Write PLC Tag (PLC Completion Ack)')

    // Claim key binds environment + station/target identity + tag path.
    const claims = await journalStore.list('v2|tag-write|')
    expect(claims).toHaveLength(1)
    expect(claims[0]?.status).toBe('uncertain')
    const scopeKey = claims[0]?.scopeKey ?? ''
    expect(scopeKey).toContain(encodeURIComponent('JPD920'))
    expect(scopeKey).toContain(encodeURIComponent('line-01'))
    expect(scopeKey).toContain(encodeURIComponent('[default]Line1/MES/CompleteAck'))

    // Repeat and conflicting value for the same tag are both refused with no second dispatch.
    const repeat = await session.runActions([{ type: 'writeTag', tag: 'completeAck', value: true }])
    const conflict = await session.runActions([
      { type: 'writeTag', tag: 'completeAck', value: false },
    ])
    expect(repeat).toBe('halted')
    expect(conflict).toBe('halted')
    expect(calls).toHaveLength(1)
    expect(session.snapshot.notice?.headline).toContain('Review unconfirmed')

    // Reload: a fresh session over the same durable journal sees the unresolved claim and blocks repeats.
    const reloaded = new StackSession(() => {}, env)
    reloaded.sync(spec, fakeEnterpriseOne())
    const afterReload = await reloaded.runActions([
      { type: 'writeTag', tag: 'completeAck', value: true },
    ])
    expect(afterReload).toBe('halted')
    expect(calls).toHaveLength(1)
    expect(reloaded.snapshot.pendingReconcile).toBeDefined()

    // Explicit operator reconciliation unlocks the tag for a fresh confirmed write.
    const token = mutationCheckpointTokenOf(reloaded.snapshot.pendingReconcile!)
    expect(token).toBeDefined()
    expect(await reloaded.acknowledgeReconcile({ verdict: 'absent', expectedToken: token! })).toBe(
      true,
    )
    result = { status: 'confirmed' }
    const retried = await reloaded.runActions([
      { type: 'writeTag', tag: 'completeAck', value: true },
    ])
    expect(retried).toBe('completed')
    expect(calls).toHaveLength(2)
    expect(reloaded.snapshot.pendingReconcile).toBeUndefined()
    session.dispose()
    reloaded.dispose()
  })

  it('keeps the confirmed path working and allows later confirmed writes to the same tag', async () => {
    const { bridge, calls } = scriptedTagBridge(
      () => ({ status: 'confirmed' }) satisfies TagWriteResult,
    )
    const session = new StackSession(() => {}, tagRuntimeEnv({ bridge }))
    session.sync(buildTagWriteSpec(), fakeEnterpriseOne())

    const first = await session.runActions([{ type: 'writeTag', tag: 'completeAck', value: true }])
    const second = await session.runActions([
      { type: 'writeTag', tag: 'completeAck', value: false },
    ])

    expect(first).toBe('completed')
    expect(second).toBe('completed')
    expect(calls).toHaveLength(2)
    const entry = session.snapshot.activity.find((item) => item.orchestration === 'tag:completeAck')
    expect(entry?.status).toBe('success')
    expect(entry?.message).toBe('Wrote false to [default]Line1/MES/CompleteAck.')
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    session.dispose()
  })
})
