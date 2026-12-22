import {
  isClaimedAttempt,
  runDurableEffect,
  type ClaimedAttempt,
} from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  compileLabelPrintIntent,
  compileOrchestrationWriteIntent,
  executeIntent,
  mutationCheckpointTokenOf,
  StackSession,
  type StackRuntimeEnv,
  type StackSpec,
} from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function printSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r11-13a-print', title: 'R11.13a Print', targets: ['android'] },
    initialCard: 'main',
    initialState: { item: 'A1' },
    orchestrations: {},
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'actions',
            id: 'act',
            buttons: [
              {
                id: 'print',
                label: 'Print Label',
                variant: 'primary',
                actions: [
                  {
                    type: 'printLabel',
                    label: 'Pallet Tag',
                    format: 'zpl',
                    zplTemplate: '^XA^FD{{state.item}}^FS^XZ',
                    copies: 1,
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

const PRINT_ACTION = {
  type: 'printLabel',
  label: 'Pallet Tag',
  format: 'zpl',
  zplTemplate: '^XA^FD{{state.item}}^FS^XZ',
  copies: 1,
} as const

function makeE1(options?: {
  readonly environment?: string
  readonly userId?: string
}): EnterpriseOne {
  return {
    user: { userId: options?.userId ?? 'OP1', environment: options?.environment ?? 'JPD920' },
    client: createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' })).client,
  }
}

function makeStrictEnv(options?: {
  readonly targetIdentity?: string
  readonly printer?: StackRuntimeEnv['labelPrinter']
  readonly effectMode?: StackRuntimeEnv['effectMode']
}): {
  readonly env: StackRuntimeEnv
  readonly store: ReturnType<typeof createMemoryJournalStore>
} {
  const store = createMemoryJournalStore({ durability: 'strict' })
  const base = createMemoryStackRuntimeEnv('r11-13a-print', {
    mutationDurability: 'strict',
    effectMode: 'live',
  })
  return {
    store,
    env: {
      ...base,
      journalStore: store,
      mutationDurability: 'strict',
      ...(options?.targetIdentity !== undefined ? { targetIdentity: options.targetIdentity } : {}),
      ...(options?.printer !== undefined ? { labelPrinter: options.printer } : {}),
      ...(options?.effectMode !== undefined ? { effectMode: options.effectMode } : {}),
    },
  }
}

describe('R11.13a — session print through the durable gateway', () => {
  it('uses the inline count for the printer, checkpoint and notice', async () => {
    const printZpl = vi.fn(async () => ({ acknowledged: false }))
    const { env, store } = makeStrictEnv({ printer: { printZpl } })
    const session = new StackSession(() => {}, env)
    session.sync(printSpec(), makeE1())
    await session.runActions([{ ...PRINT_ACTION, zplTemplate: '^XA^PQ2^XZ', copies: 5 }])
    expect(printZpl).toHaveBeenCalledWith(expect.objectContaining({ copies: 2, zpl: '^XA^PQ2^XZ' }))
    expect(await store.list('v2|mutation-checkpoint|')).toMatchObject([
      { payload: { resolvedInputs: { copies: 2 }, inputsSummary: '2 copies' } },
    ])
    expect(session.snapshot.notice?.guidance).toContain('Sent 2 copies')
    session.dispose()
  })

  it('refuses an over-cap template before claiming or sending the print', async () => {
    const printZpl = vi.fn(async () => ({ acknowledged: true }))
    const { env, store } = makeStrictEnv({ printer: { printZpl } })
    const session = new StackSession(() => {}, env)
    session.sync(printSpec(), makeE1())
    await session.runActions([{ ...PRINT_ACTION, zplTemplate: '^XA^PQ51^XZ' }])
    expect(printZpl).not.toHaveBeenCalled()
    expect(await store.list('v2|mutation-checkpoint|')).toHaveLength(0)
    expect(session.snapshot.notice?.guidance).toBe(
      'Set the label template quantity to a number from 1 to 50.',
    )
    session.dispose()
  })

  it('requires effectMode at the type level and fails closed with a typed error when runtime config omits it', async () => {
    const baseEnv = createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })
    const { effectMode: omittedMode, ...withoutMode } = baseEnv
    // @ts-expect-error StackRuntimeEnv.effectMode is required; no implicit live default
    const missingModeEnv: StackRuntimeEnv = withoutMode
    expect(omittedMode).toBe('live')
    expect(Object.hasOwn(missingModeEnv, 'effectMode')).toBe(false)

    const printZpl = vi.fn(async () => ({ acknowledged: true }))
    const { env, store } = makeStrictEnv({ printer: { printZpl } })
    const untypedEnv = { ...env } as Record<string, unknown>
    delete untypedEnv['effectMode']
    const session = new StackSession(() => {}, untypedEnv as unknown as StackRuntimeEnv)
    session.sync(printSpec(), makeE1())
    await expect(session.runActions([PRINT_ACTION])).rejects.toBeInstanceOf(JdeConfigurationError)
    expect(printZpl).not.toHaveBeenCalled()
    expect(await store.list('v2|mutation-checkpoint|')).toHaveLength(0)
    session.dispose()
  })

  it('treats an unacknowledged printer handoff as uncertain, blocks repeats across reload, and requires token-bound reconciliation', async () => {
    const calls: unknown[] = []
    const mutable = { acknowledged: false, fail: false }
    const printer = {
      printZpl: vi.fn(async (request: unknown) => {
        calls.push(request)
        if (mutable.fail) {
          throw new Error('printer link dropped')
        }
        return { acknowledged: mutable.acknowledged }
      }),
    }
    const { env, store } = makeStrictEnv({ printer, targetIdentity: 'printer-line-A' })
    const spec = printSpec()
    const session = new StackSession(() => {}, env)
    session.sync(spec, makeE1())

    const first = await session.runActions([PRINT_ACTION])
    expect(first).toBe('halted')
    expect(calls).toHaveLength(1)
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.pendingReconcile?.intent?.kind).toBe('print')
    expect(session.snapshot.pendingReconcile?.executionEnvelope?.targetIdentity).toBe(
      'printer-line-A',
    )
    expect(session.snapshot.sessionPhase).toBe('reconciling')
    expect(session.snapshot.notice?.headline).not.toContain('Printed')
    expect(
      `${session.snapshot.notice?.headline ?? ''} ${session.snapshot.notice?.guidance ?? ''}`,
    ).toContain('Sent to printer (not confirmed)')
    const claims = await store.list<Record<string, unknown>>('v2|mutation-checkpoint|')
    expect(claims).toHaveLength(1)
    expect(claims[0]?.status).toBe('uncertain')

    const repeat = await session.runActions([PRINT_ACTION])
    expect(repeat).toBe('halted')
    expect(calls).toHaveLength(1)

    const reloaded = new StackSession(() => {}, env)
    reloaded.sync(spec, makeE1())
    const afterReload = await reloaded.runActions([PRINT_ACTION])
    expect(afterReload).toBe('halted')
    expect(calls).toHaveLength(1)
    expect(reloaded.snapshot.pendingReconcile).toBeDefined()

    const token = mutationCheckpointTokenOf(reloaded.snapshot.pendingReconcile!)
    expect(token).toBeDefined()
    // Stale revision token cannot unlock the pending print.
    expect(
      await reloaded.acknowledgeReconcile({
        verdict: 'absent',
        expectedToken: { ...token!, revision: 'stale-revision' },
      }),
    ).toBe(false)
    expect(calls).toHaveLength(1)
    expect(reloaded.snapshot.pendingReconcile).toBeDefined()

    // Wrong destination / identity envelope cannot unlock the pending print.
    const wrongTargetEnv: StackRuntimeEnv = { ...env, targetIdentity: 'printer-line-B' }
    const wrongTarget = new StackSession(() => {}, wrongTargetEnv)
    wrongTarget.sync(spec, makeE1())
    await wrongTarget.runActions([PRINT_ACTION])
    expect(wrongTarget.snapshot.pendingReconcile).toBeDefined()
    expect(
      await wrongTarget.acknowledgeReconcile({
        verdict: 'absent',
        expectedToken: token!,
        expectedEnvelope: wrongTarget.snapshot.executionEnvelope,
      }),
    ).toBe(false)
    expect(calls).toHaveLength(1)
    const wrongIdentityEnv: StackRuntimeEnv = { ...env }
    const wrongIdentity = new StackSession(() => {}, wrongIdentityEnv)
    wrongIdentity.sync(spec, makeE1({ environment: 'JDV920' }))
    await wrongIdentity.runActions([PRINT_ACTION])
    expect(
      await wrongIdentity.acknowledgeReconcile({
        verdict: 'absent',
        expectedToken: token!,
        expectedEnvelope: wrongIdentity.snapshot.executionEnvelope,
      }),
    ).toBe(false)
    expect(calls).toHaveLength(1)

    // Explicit reconciliation with the exact token + envelope, then a fresh acknowledged print.
    expect(
      await reloaded.acknowledgeReconcile({
        verdict: 'absent',
        expectedToken: token!,
        expectedEnvelope: reloaded.snapshot.executionEnvelope,
      }),
    ).toBe(true)
    expect(reloaded.snapshot.pendingReconcile).toBeUndefined()
    mutable.acknowledged = true
    mutable.fail = false
    const retried = await reloaded.runActions([PRINT_ACTION])
    expect(retried).toBe('completed')
    expect(calls).toHaveLength(2)
    expect(reloaded.snapshot.notice?.headline).toBe('Printed "Pallet Tag"')
    expect(reloaded.snapshot.pendingReconcile).toBeUndefined()
    session.dispose()
    reloaded.dispose()
    wrongTarget.dispose()
    wrongIdentity.dispose()
  })

  it.each([{ acknowledged: 'false' }, { acknowledged: true, detail: 123 }])(
    'requires reconciliation across reload for malformed print receipt %j',
    async (receipt) => {
      const printZpl = vi.fn().mockResolvedValue(receipt)
      const { env, store } = makeStrictEnv({ printer: { printZpl } })
      const session = new StackSession(() => {}, env)
      session.sync(printSpec(), makeE1())
      await session.runActions([PRINT_ACTION])
      expect(session.snapshot.notice?.guidance).toContain(
        'The printer returned an unreadable receipt. Check the printer before reprinting.',
      )
      expect(await store.list('v2|mutation-checkpoint|')).toMatchObject([{ status: 'uncertain' }])
      session.dispose()

      const reloaded = new StackSession(() => {}, env)
      reloaded.sync(printSpec(), makeE1())
      expect(await reloaded.runActions([PRINT_ACTION])).toBe('halted')
      expect(reloaded.snapshot.sessionPhase).toBe('reconciling')
      expect(printZpl).toHaveBeenCalledTimes(1)
      reloaded.dispose()
    },
  )

  it('reports uncertain on reload during an in-flight print and never re-prints automatically', async () => {
    let resolvePrint!: (value: { readonly acknowledged: boolean }) => void
    const printCalls: unknown[] = []
    const printer = {
      printZpl: vi.fn(
        (request: unknown) =>
          new Promise<{ readonly acknowledged: boolean }>((resolve) => {
            printCalls.push(request)
            resolvePrint = resolve
          }),
      ),
    }
    const { env } = makeStrictEnv({ printer })
    const spec = printSpec()
    const session1 = new StackSession(() => {}, env)
    session1.sync(spec, makeE1())
    const inFlight = session1.runActions([PRINT_ACTION])
    await vi.waitFor(() => expect(printCalls).toHaveLength(1))

    // Reload in a fresh session while the printer has not answered.
    const session2 = new StackSession(() => {}, env)
    session2.sync(spec, makeE1())
    session2.startCurrentCard()
    await vi.waitFor(() => {
      expect(session2.snapshot.pendingReconcile).toBeDefined()
    })
    expect(session2.snapshot.pendingReconcile?.label).toBe('Pallet Tag')
    expect(session2.snapshot.pendingReconcile?.intent?.kind).toBe('print')
    expect(session2.snapshot.sessionPhase).toBe('reconciling')

    // The old UI is disposed without settling; completion of the old promise still settles durable
    // storage and must never trigger a second print on the reloaded session.
    session1.dispose()
    resolvePrint({ acknowledged: false })
    await inFlight
    const retryOnReloaded = await session2.runActions([PRINT_ACTION])
    expect(retryOnReloaded).toBe('halted')
    expect(printCalls).toHaveLength(1)
    expect(session2.snapshot.pendingReconcile).toBeDefined()
    session2.dispose()
  })

  it('settles the durable claim even when the UI is disposed mid-flight (success clears, unknown stays blocked)', async () => {
    const ackStore = createMemoryJournalStore({ durability: 'strict' })
    let resolveAck!: (value: { readonly acknowledged: boolean }) => void
    const ackPrinter = {
      printZpl: vi.fn(
        () =>
          new Promise<{ readonly acknowledged: boolean }>((resolve) => {
            resolveAck = resolve
          }),
      ),
    }
    const ackEnv: StackRuntimeEnv = {
      ...createMemoryStackRuntimeEnv('r11-13a-stale-ack', {
        mutationDurability: 'strict',
        effectMode: 'live',
      }),
      journalStore: ackStore,
      mutationDurability: 'strict',
      labelPrinter: ackPrinter,
    }
    const session = new StackSession(() => {}, ackEnv)
    session.sync(printSpec(), makeE1())
    const pending = session.runActions([PRINT_ACTION])
    await vi.waitFor(() => expect(ackPrinter.printZpl).toHaveBeenCalledTimes(1))
    session.dispose()
    resolveAck({ acknowledged: true })
    await pending
    expect(await ackStore.list('v2|mutation-checkpoint|')).toHaveLength(0)
    expect(ackPrinter.printZpl).toHaveBeenCalledTimes(1)

    const uncertainStore = createMemoryJournalStore({ durability: 'strict' })
    let rejectUncertain!: (reason?: unknown) => void
    const uncertainPrinter = {
      printZpl: vi.fn(
        () =>
          new Promise<{ readonly acknowledged: boolean }>((_resolve, reject) => {
            rejectUncertain = reject
          }),
      ),
    }
    const uncertainEnv: StackRuntimeEnv = {
      ...createMemoryStackRuntimeEnv('r11-13a-stale-unknown', {
        mutationDurability: 'strict',
        effectMode: 'live',
      }),
      journalStore: uncertainStore,
      mutationDurability: 'strict',
      labelPrinter: uncertainPrinter,
    }
    const unknownSession = new StackSession(() => {}, uncertainEnv)
    unknownSession.sync(printSpec(), makeE1())
    const unknownPending = unknownSession.runActions([PRINT_ACTION])
    await vi.waitFor(() => expect(uncertainPrinter.printZpl).toHaveBeenCalledTimes(1))
    unknownSession.dispose()
    rejectUncertain(new Error('socket closed after frame'))
    await unknownPending
    const records = await uncertainStore.list('v2|mutation-checkpoint|')
    expect(records).toHaveLength(1)
    expect(records[0]?.status).toBe('uncertain')
  })

  it('refuses restricted modes with zero claims and zero printer effects', async () => {
    const modes: readonly NonNullable<StackRuntimeEnv['effectMode']>[] = [
      'preview',
      'simulation',
      'design',
      'read-only',
      'demo',
    ]
    for (const effectMode of modes) {
      const printZpl = vi.fn(async () => ({ acknowledged: true }))
      const { env, store } = makeStrictEnv({ printer: { printZpl }, effectMode })
      const session = new StackSession(() => {}, env)
      session.sync(printSpec(), makeE1())
      const outcome = await session.runActions([PRINT_ACTION])
      expect(outcome, `${effectMode} must refuse print`).toBe('halted')
      expect(printZpl, `${effectMode} must have zero printer effects`).not.toHaveBeenCalled()
      expect(await store.list('v2|mutation-checkpoint|')).toHaveLength(0)
      expect(session.snapshot.pendingReconcile).toBeUndefined()
      expect(session.snapshot.notice?.status).toBe('failure')
      expect(`${session.snapshot.notice?.headline ?? ''}`).not.toContain('Printed "Pallet Tag"')
      session.dispose()
    }
  })

  it('rejects executeIntent bypasses and destination/kind mismatches with zero printer calls', async () => {
    const printZpl = vi.fn(async () => ({ acknowledged: true }))
    const printer = { printZpl }
    const { store } = makeStrictEnv({ printer })

    const forged = {
      schemaVersion: 1,
      scopeKey: 'forged',
      attemptId: 'att-forged',
      revision: 'rev-forged',
      status: 'pending',
      stepIndex: 0,
      steps: [],
      payload: {},
      createdAtMs: 1,
      updatedAtMs: 1,
    } as unknown as ClaimedAttempt
    expect(isClaimedAttempt(forged)).toBe(false)
    await expect(executeIntent(forged, { printer, expectedKind: 'print' })).rejects.toBeInstanceOf(
      JdeConfigurationError,
    )
    expect(printZpl).toHaveBeenCalledTimes(0)

    const printIntent = compileLabelPrintIntent({
      label: 'Pallet Tag',
      zpl: '^XA^FDTEST^FS^XZ',
      copies: 1,
      endpoint: 'tcp://192.168.10.50:9100',
    })
    await runDurableEffect({
      store,
      scopeKey: 'r11-13a:wrong-kind',
      payload: { intent: printIntent },
      dispatch: async (attempt) => {
        await expect(
          executeIntent(attempt, { printer, expectedKind: 'orchestration' }),
        ).rejects.toBeInstanceOf(JdeConfigurationError)
        expect(printZpl).toHaveBeenCalledTimes(0)
        return { outcome: 'rejected', dispatch: 'not-sent' }
      },
    })

    const otherIntent = compileOrchestrationWriteIntent('ORCH_OTHER', {
      inputs: [{ name: 'Item', value: 'A1' }],
    })
    await runDurableEffect({
      store,
      scopeKey: 'r11-13a:wrong-intent-for-print',
      payload: { intent: otherIntent },
      dispatch: async (attempt) => {
        await expect(
          executeIntent(attempt, { printer, expectedKind: 'print' }),
        ).rejects.toBeInstanceOf(JdeConfigurationError)
        expect(printZpl).toHaveBeenCalledTimes(0)
        return { outcome: 'rejected', dispatch: 'not-sent' }
      },
    })
  })
})
