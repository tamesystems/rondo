import { describe, expect, it, vi } from 'vite-plus/test'

import {
  CheckpointWriteError,
  isCheckpointWriteError,
  isNotSentError,
  runDurableDraftEffect,
  submitDurably,
  type DraftSubmissionStatus,
} from './index.ts'

function createFixture(outcome: 'confirmed' | 'rejected' | 'uncertain' = 'confirmed') {
  const controller = new AbortController()
  const pending = { pending: true, posted: false }
  const store = { write: vi.fn(async (_draft: typeof pending) => {}) }
  const submit = vi.fn(async (): Promise<DraftSubmissionStatus> => ({ outcome }))
  const settle = (draft: typeof pending, result: { outcome: 'confirmed' | 'rejected' }) => ({
    ...draft,
    pending: false,
    posted: result.outcome === 'confirmed',
  })
  return { controller, pending, store, submit, settle, signal: controller.signal }
}

describe('draft-backed durable submission', () => {
  it('waits for checkpoint persistence before dispatch', async () => {
    const f = createFixture()
    let release!: () => void
    f.store.write.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    const run = submitDurably(f)
    await Promise.resolve()
    expect(f.submit).not.toHaveBeenCalled()
    release()
    expect((await run).outcome).toBe('confirmed')
  })

  it('throws branded CheckpointWriteError before dispatch on storage failure', async () => {
    const f = createFixture()
    f.store.write.mockRejectedValueOnce(new Error('disk full'))
    try {
      await submitDurably(f)
      expect.unreachable('expected CheckpointWriteError')
    } catch (caught: unknown) {
      expect(caught).toBeInstanceOf(CheckpointWriteError)
      expect(isCheckpointWriteError(caught)).toBe(true)
    }
    expect(f.submit).not.toHaveBeenCalled()
  })

  it.each(['confirmed', 'rejected', 'uncertain'] as const)(
    'settles %s reply cleanly',
    async (outcome) => {
      const f = createFixture(outcome)
      const expectedDraft = outcome === 'uncertain' ? f.pending : f.settle(f.pending, { outcome })
      const result = await submitDurably(f)
      expect(result).toMatchObject({ outcome, draft: expectedDraft })
      expect(f.store.write.mock.calls).toEqual(
        outcome === 'uncertain' ? [[f.pending]] : [[f.pending], [expectedDraft]],
      )
    },
  )

  it('retains pending checkpoint when settlement write fails after dispatch', async () => {
    const f = createFixture()
    f.store.write.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('io error'))
    expect(await submitDurably(f)).toMatchObject({ outcome: 'uncertain', draft: f.pending })
    expect(f.submit).toHaveBeenCalledTimes(1)
  })

  it('skips storage and dispatch when already aborted', async () => {
    const f = createFixture()
    f.controller.abort('user-left')
    await expect(submitDurably(f)).rejects.toBe('user-left')
    expect(f.store.write).not.toHaveBeenCalled()
    expect(f.submit).not.toHaveBeenCalled()
  })

  it('settles rejected without dispatch when aborted during checkpoint write', async () => {
    const f = createFixture()
    f.store.write.mockImplementationOnce(async () => {
      f.controller.abort('session-changed')
    })
    const draft = f.settle(f.pending, { outcome: 'rejected' })
    expect(await submitDurably(f)).toMatchObject({ outcome: 'rejected', draft })
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.store.write.mock.calls).toEqual([[f.pending], [draft]])
  })

  it('keeps checkpoint when dispatch throws on abort', async () => {
    const f = createFixture()
    f.submit.mockImplementationOnce(async () => {
      f.controller.abort('cancelled-in-flight')
      throw f.signal.reason
    })
    expect(await submitDurably(f)).toMatchObject({ outcome: 'uncertain', draft: f.pending })
    expect(f.store.write.mock.calls).toEqual([[f.pending]])
  })

  it('detects direct and details.dispatch not-sent evidence', () => {
    expect(isNotSentError({ dispatch: 'not-sent' })).toBe(true)
    expect(isNotSentError({ details: { dispatch: 'not-sent' } })).toBe(true)
    expect(isNotSentError({ dispatch: 'sent' })).toBe(false)
    expect(isNotSentError(new Error('network'))).toBe(false)
  })

  it.each([
    'confirmed',
    'not-sent',
    'rollback-write-fail',
    'ambiguous',
    'invalid-reply',
    'settlement-write-fail',
    'checkpoint-write-fail',
  ] as const)('runDurableDraftEffect handles %s safely', async (scenario) => {
    const writes: string[] = []
    const notSentError = Object.assign(new Error('denied'), {
      details: { dispatch: 'not-sent' as const },
    })
    const dispatch = vi.fn(async () => {
      expect(writes).toEqual(['pending'])
      if (scenario === 'ambiguous') {
        throw new Error('socket reset')
      }
      if (scenario === 'not-sent' || scenario === 'rollback-write-fail') {
        throw notSentError
      }
      return { tracking: 42 }
    })

    const promise = runDurableDraftEffect({
      store: {
        write: async (value: string) => {
          if (
            scenario === 'checkpoint-write-fail' ||
            (writes.length > 0 && scenario.endsWith('write-fail'))
          ) {
            throw new Error('storage error')
          }
          writes.push(value)
        },
      },
      pending: 'pending',
      signal: new AbortController().signal,
      dispatch,
      validate: () => scenario !== 'invalid-reply',
      settle: (_pending, reply) => String(reply.tracking),
      rollback: () => 'ready',
    })

    if (scenario === 'checkpoint-write-fail') {
      await expect(promise).rejects.toBeInstanceOf(CheckpointWriteError)
      expect(dispatch).not.toHaveBeenCalled()
    } else if (scenario === 'confirmed') {
      expect(await promise).toEqual({
        outcome: 'confirmed',
        draft: '42',
        result: { tracking: 42 },
      })
      expect(writes).toEqual(['pending', '42'])
    } else if (scenario === 'not-sent') {
      expect(await promise).toEqual({
        outcome: 'rejected',
        draft: 'ready',
        error: notSentError,
      })
      expect(writes).toEqual(['pending', 'ready'])
    } else {
      expect(await promise).toEqual({ outcome: 'uncertain', draft: 'pending' })
      expect(writes).toEqual(['pending'])
    }
  })
})
