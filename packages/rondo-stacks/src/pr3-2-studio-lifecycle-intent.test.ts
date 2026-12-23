import { AttemptConflictError } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import { OutcomeUnknownError } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import * as gateway from './core.ts'

const scopeKey = 'studio-lifecycle'
const methods = {
  reserve: 'reserveUdo',
  unreserve: 'unreserveUdo',
  save: 'saveUdo',
  saveAs: 'saveAsUdo',
  publish: 'requestPublish',
  updateNote: 'updateNote',
  deleteNote: 'deleteNote',
} as const
const actions = Object.keys(methods) as gateway.StudioLifecycleAction[]
const intentFor = (action: gateway.StudioLifecycleAction): gateway.StudioLifecycleWriteIntent => ({
  kind: 'studioLifecycleWrite',
  action,
  udoType: 'ORCH',
  omwObjectName: 'ORCH_1',
  environment: 'JDV920',
  draftFingerprint: 'abc',
})

function setup(send = vi.fn(async (..._call: unknown[]): Promise<unknown> => 'done')) {
  const journalStore = createMemoryJournalStore()
  const client = Object.fromEntries(
    Object.values(methods).map((method) => [method, (...args: unknown[]) => send(method, ...args)]),
  ) as Record<(typeof methods)[keyof typeof methods], () => Promise<unknown>>
  const run = (action: gateway.StudioLifecycleAction, isNotSent = (_error: unknown) => false) =>
    gateway.runStudioDurableIntent({
      scopeKey,
      journalStore,
      releaseOnTerminal: true,
      intent: intentFor(action),
      transports: { studioLifecycle: { client, args: ['ORCH', action], isNotSent } },
    })
  return { journalStore, send, run }
}

describe('studioLifecycleWrite intent', () => {
  it.each(actions)('sends %s to its own client method and releases the claim', async (action) => {
    const { journalStore, send, run } = setup()
    await expect(run(action)).resolves.toEqual({ kind: 'studioLifecycleWrite', result: 'done' })
    expect(send.mock.calls).toEqual([[methods[action], 'ORCH', action]])
    expect(await journalStore.read(scopeKey)).toBeNull()
  })

  it('refuses unknown actions, blank identities and a missing connection before dispatch', async () => {
    expect(gateway.isDurableWriteIntent(intentFor('save'))).toBe(true)
    for (const invalid of [
      { action: 'erase' },
      { action: 'toString' },
      { udoType: '' },
      { omwObjectName: ' ' },
      { environment: '' },
      { draftFingerprint: '' },
    ]) {
      expect(gateway.isDurableWriteIntent({ ...intentFor('save'), ...invalid })).toBe(false)
    }
    await expect(
      gateway.runStudioDurableIntent({
        scopeKey,
        journalStore: createMemoryJournalStore(),
        intent: intentFor('save'),
        transports: {},
      }),
    ).rejects.toThrow(JdeConfigurationError)
  })

  it('blocks every other action after an unconfirmed write until its own attempt is reconciled', async () => {
    const send = vi.fn(async (..._call: unknown[]): Promise<unknown> => {
      throw new Error('HTTP 503')
    })
    const { journalStore, run } = setup(send)
    const failure = await run('save').catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(OutcomeUnknownError)
    expect((failure as Error).message).toContain('HTTP 503')
    for (const action of actions) {
      await expect(run(action)).rejects.toThrow(AttemptConflictError)
    }
    expect(send).toHaveBeenCalledOnce()
    const claim = await gateway.inspectStudioUnresolvedClaim(journalStore, scopeKey)
    const target = { store: journalStore, scopeKey, verdict: 'confirmed', message: 'ok' } as const
    expect(await gateway.reconcileStudioDurableClaim({ ...target, attemptId: 'other' })).toBe(false)
    expect(await gateway.inspectStudioUnresolvedClaim(journalStore, scopeKey)).toEqual(claim)
    expect(
      await gateway.reconcileStudioDurableClaim({ ...target, attemptId: claim!.attemptId }),
    ).toBe(true)
    send.mockResolvedValue('done')
    await expect(run('publish')).resolves.toMatchObject({ result: 'done' })
  })

  it('releases the claim only when the caller proves the write was not sent', async () => {
    const conflict = new Error('Conflict')
    const send = vi.fn(async (..._call: unknown[]): Promise<unknown> => {
      throw conflict
    })
    const { journalStore, run } = setup(send)
    await expect(run('save', (error) => error === conflict)).rejects.toBe(conflict)
    expect(await journalStore.read(scopeKey)).toBeNull()
    await expect(run('save')).rejects.toThrow(OutcomeUnknownError)
  })
})
