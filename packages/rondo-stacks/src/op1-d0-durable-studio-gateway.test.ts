import {
  AttemptConflictError,
  CheckpointWriteError,
  dispatchOwnershipKey,
  isClaimedAttempt,
  runDurableEffect,
  stableBytesDigest,
  type ClaimedAttempt,
} from '@tamesystems/durable-effects'
import {
  createFaultyJournalStore,
  createMemoryJournalStore,
} from '@tamesystems/durable-effects/testing'
import { JdeConfigurationError, JdeError } from '@tamesystems/jde-wire'
import { OutcomeUnknownError } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import * as gateway from './core.ts'
import * as mutationJournal from './mutation-checkpoint-journal.ts'

const bytes = new Uint8Array([80, 75, 3, 4])
const upload = { fileName: 'service.zip', uniqueId: 'archive', bytes }
const stage = {
  kind: 'studioImportStage',
  fileName: upload.fileName,
  uniqueId: upload.uniqueId,
  byteLength: bytes.length,
  bytesDigest: stableBytesDigest(bytes),
} as const
const commit = {
  kind: 'studioImportCommit',
  uniqueId: 'archive',
  selectedFiles: ['A', 'B'],
} as const
const step = {
  kind: 'studioDebugStep',
  omwObjectName: 'ORC_TEST',
  environment: 'JDV920',
  action: 'stepNext',
} as const
const receipt = { uniqueId: 'archive', uploadComplete: true, fileList: ['A', 'B'] }

function ports() {
  const stageImportFile = vi.fn(async () => receipt)
  const commitStagedImport = vi.fn(async () => ['A', 'B'])
  const dispatchStep = vi.fn(async () => ({ status: 'paused' }))
  return {
    mediaUploadBytes: bytes,
    studioImport: { stageImportFile, commitStagedImport },
    studioDebug: { dispatchStep },
  }
}

describe('Studio durable write gateway', () => {
  it('binds bounded frozen Studio intents to the exact ZIP, selection and debug target', () => {
    for (const intent of [stage, commit, step]) {
      expect(gateway.isDurableWriteIntent(intent)).toBe(true)
    }
    const files = ['A', 'B']
    const staged = gateway.compileStudioImportStageIntent(upload)
    const selected = gateway.compileStudioImportCommitIntent({
      uniqueId: 'archive',
      selectedFiles: files,
    })
    const debug = gateway.compileStudioDebugStepIntent(step)
    files.pop()
    expect([staged, selected, debug]).toEqual([stage, commit, step])
    for (const intent of [staged, selected, debug]) {
      expect(gateway.isDurableWriteIntent(intent)).toBe(true)
      expect(Object.isFrozen(intent)).toBe(true)
    }
    expect(Object.isFrozen(selected.selectedFiles)).toBe(true)
    expect(() =>
      gateway.compileStudioImportCommitIntent({
        uniqueId: 'archive',
        selectedFiles: Array<string>(10_001).fill('A'),
      }),
    ).toThrow(JdeConfigurationError)
    for (const action of ['start', 'stepNext', 'continueToBreakpoint', 'stop'] as const) {
      expect(gateway.compileStudioDebugStepIntent({ ...step, action })).toEqual({ ...step, action })
    }
  })

  it('rejects missing Studio identities, empty uploads, blank selections and unknown controls', () => {
    for (const invalid of [{ fileName: ' ' }, { uniqueId: '' }, { bytes: new Uint8Array() }]) {
      expect(() => gateway.compileStudioImportStageIntent({ ...upload, ...invalid })).toThrow(
        JdeConfigurationError,
      )
    }
    for (const invalid of [
      { uniqueId: ' ' },
      { selectedFiles: [] },
      { selectedFiles: ['A', ' '] },
    ]) {
      const input = { ...commit, ...invalid }
      expect(gateway.isDurableWriteIntent(input)).toBe(false)
      expect(() => gateway.compileStudioImportCommitIntent(input)).toThrow(JdeConfigurationError)
    }
    for (const invalid of [
      { omwObjectName: '' },
      { environment: ' ' },
      { action: 'restart' as gateway.StudioDebugAction },
    ]) {
      const input = { ...step, ...invalid }
      expect(gateway.isDurableWriteIntent(input)).toBe(false)
      expect(() => gateway.compileStudioDebugStepIntent(input)).toThrow(JdeConfigurationError)
    }
    for (const invalid of [
      { fileName: ' ' },
      { uniqueId: '' },
      { byteLength: 0 },
      { bytesDigest: '' },
    ]) {
      expect(gateway.isDurableWriteIntent({ ...stage, ...invalid })).toBe(false)
    }
  })

  it('consumes one live permit before each Studio handoff and sends only the claimed arguments', async () => {
    const transports = ports()
    for (const intent of [stage, commit, step]) {
      const result = await runDurableEffect({
        store: createMemoryJournalStore(),
        scopeKey: intent.kind,
        payload: { intent },
        dispatch: async (attempt) => {
          const handoff = vi.fn(() => expect(isClaimedAttempt(attempt)).toBe(false))
          const execution = gateway.executeIntent(attempt, {
            ...transports,
            onHandoffCommitted: handoff,
          })
          const synchronousCalls = handoff.mock.calls.length
          const output = await execution
          expect(synchronousCalls).toBe(1)
          await expect(gateway.executeIntent(attempt, transports)).rejects.toMatchObject({
            dispatch: 'not-sent',
          })
          return { outcome: 'confirmed', output }
        },
      })
      expect(result).toMatchObject({ outcome: 'confirmed', output: { kind: intent.kind } })
    }
    expect(transports.studioImport.stageImportFile.mock.calls).toEqual([
      ['service.zip', 'archive', 'UEsDBA=='],
    ])
    expect(transports.studioImport.commitStagedImport.mock.calls).toEqual([['archive', ['A', 'B']]])
    expect(transports.studioDebug.dispatchStep.mock.calls).toEqual([['stepNext']])
  })

  it('blocks substituted bytes and forged, revoked, stale or wrong-kind Studio permits without dispatch', async () => {
    const transports = ports()
    for (const intent of [stage, commit, step]) {
      let revoked: ClaimedAttempt | undefined
      let current = true
      const result = await runDurableEffect({
        store: createMemoryJournalStore(),
        scopeKey: intent.kind,
        payload: { intent },
        admit: () => current,
        dispatch: async (attempt) => {
          revoked = attempt
          await expect(gateway.executeIntent({ ...attempt }, transports)).rejects.toMatchObject({
            dispatch: 'not-sent',
          })
          await expect(
            gateway.executeIntent(attempt, { ...transports, expectedKind: 'tag' }),
          ).rejects.toThrow(/bound to/)
          await expect(gateway.executeIntent(attempt, {})).rejects.toMatchObject({
            dispatch: 'not-sent',
          })
          if (intent.kind === 'studioImportStage') {
            for (const mediaUploadBytes of [
              undefined,
              bytes.slice(1),
              new Uint8Array(bytes.length),
            ]) {
              await expect(
                gateway.executeIntent(attempt, { ...transports, mediaUploadBytes }),
              ).rejects.toThrow(/bytes/)
            }
          }
          expect(isClaimedAttempt(attempt)).toBe(true)
          current = false
          await expect(gateway.executeIntent(attempt, transports)).rejects.toMatchObject({
            domainCode: 'SESSION_CHANGED',
          })
          return { outcome: 'rejected', dispatch: 'not-sent' }
        },
      })
      expect(result.outcome).toBe('rejected')
      current = true
      await expect(gateway.executeIntent(revoked!, transports)).rejects.toMatchObject({
        dispatch: 'not-sent',
      })
    }
    expect(transports.studioImport.stageImportFile).not.toHaveBeenCalled()
    expect(transports.studioImport.commitStagedImport).not.toHaveBeenCalled()
    expect(transports.studioDebug.dispatchStep).not.toHaveBeenCalled()
  })

  it('holds the pending Studio claim during dispatch and settles only on acknowledgement', async () => {
    const journalStore = createMemoryJournalStore()
    const scopeKey = 'studio-stage'
    const transports = ports()
    transports.studioImport.stageImportFile.mockImplementation(async () => {
      const record = await journalStore.read(scopeKey)
      expect(record).toMatchObject({ status: 'pending', payload: { intent: stage } })
      expect(
        await journalStore.ownership.isHeld(dispatchOwnershipKey(scopeKey, record!.attemptId)),
      ).toBe(true)
      return receipt
    })
    const result = await gateway.runStudioDurableIntent({
      intent: stage,
      scopeKey,
      journalStore,
      transports,
    })
    expect(result).toEqual({ kind: stage.kind, receipt })
    expect(await journalStore.read(scopeKey)).toMatchObject({ status: 'confirmed' })
    await expect(
      gateway.runStudioDurableIntent({
        intent: commit,
        scopeKey: 'commit',
        journalStore,
        transports,
      }),
    ).resolves.toEqual({ kind: commit.kind, result: ['A', 'B'] })
    await expect(
      gateway.runStudioDurableIntent({ intent: step, scopeKey: 'debug', journalStore, transports }),
    ).resolves.toEqual({ kind: step.kind, reply: { status: 'paused' } })
  })

  it('records pre-dispatch failures and explicit Studio rejections as rejected', async () => {
    const journalStore = createMemoryJournalStore()
    const transports = ports()
    await expect(
      gateway.runStudioDurableIntent({
        intent: stage,
        scopeKey: 'mismatch',
        journalStore,
        transports: { ...transports, mediaUploadBytes: bytes.slice(1) },
      }),
    ).rejects.toThrow(JdeConfigurationError)
    expect(transports.studioImport.stageImportFile).not.toHaveBeenCalled()
    expect(await journalStore.read('mismatch')).toMatchObject({ status: 'rejected' })
    const rejection = new JdeError('rejected')
    transports.studioImport.commitStagedImport.mockRejectedValue(rejection)
    await expect(
      gateway.runStudioDurableIntent({
        intent: commit,
        scopeKey: 'deny',
        journalStore,
        transports,
      }),
    ).rejects.toBe(rejection)
    expect(await journalStore.read('deny')).toMatchObject({ status: 'rejected' })
  })

  it('blocks replay after a dropped Studio reply in both supplied and default journals', async () => {
    const missingStorageTransports = ports()
    await expect(
      gateway.runStudioDurableIntent({
        intent: step,
        scopeKey: 'lost-debug-no-storage',
        transports: missingStorageTransports,
      }),
    ).rejects.toThrow(JdeConfigurationError)
    expect(missingStorageTransports.studioDebug.dispatchStep).not.toHaveBeenCalled()

    const backing = new Map<string, string>()
    const fakeStorage = {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => {
        backing.set(key, value)
      },
      removeItem: (key: string) => {
        backing.delete(key)
      },
      get length() {
        return backing.size
      },
      key: (index: number) => [...backing.keys()][index] ?? null,
    }
    const previousStorage = (globalThis as { localStorage?: unknown }).localStorage
    const nav = globalThis.navigator as unknown as Record<string, unknown>
    const previousLocks = Object.getOwnPropertyDescriptor(nav, 'locks')
    Object.defineProperty(globalThis, 'localStorage', {
      value: fakeStorage,
      configurable: true,
      writable: true,
    })
    try {
      // Without IndexedDB and without Web Locks, plain localStorage must fail closed (never strict).
      Object.defineProperty(nav, 'locks', {
        value: undefined,
        configurable: true,
        writable: true,
      })
      expect(gateway.resolveStudioDurableJournalStore()).toBeUndefined()
      const unfencedTransports = ports()
      await expect(
        gateway.runStudioDurableIntent({
          intent: step,
          scopeKey: 'lost-debug-unfenced',
          transports: unfencedTransports,
        }),
      ).rejects.toThrow(JdeConfigurationError)
      expect(unfencedTransports.studioDebug.dispatchStep).not.toHaveBeenCalled()

      // With Web Locks present, localStorage CAS serializes cross-tab access and blocks replay.
      const lockNames: string[] = []
      const activeLocks = new Set<string>()
      const chains = new Map<string, Promise<void>>()
      Object.defineProperty(nav, 'locks', {
        value: {
          async request<T>(
            name: string,
            options: { readonly ifAvailable?: boolean | undefined },
            callback: (lock: unknown) => T | Promise<T>,
          ): Promise<T> {
            lockNames.push(name)
            if (options.ifAvailable === true && activeLocks.has(name)) {
              return await callback(null)
            }
            const prev = chains.get(name) ?? Promise.resolve()
            const next = prev.then(async () => {
              activeLocks.add(name)
              try {
                return await callback({ name })
              } finally {
                activeLocks.delete(name)
              }
            })
            const settled = next.then(
              () => undefined,
              () => undefined,
            )
            chains.set(name, settled)
            return await next
          },
        },
        configurable: true,
        writable: true,
      })
      const resolvedStore = gateway.resolveStudioDurableJournalStore()
      expect(resolvedStore?.durability).toBe('strict')
      for (const journalStore of [createMemoryJournalStore(), undefined]) {
        const transports = ports()
        const error = new OutcomeUnknownError('Lost the debug reply')
        transports.studioDebug.dispatchStep.mockRejectedValue(error)
        const options = { intent: step, scopeKey: 'lost-debug', journalStore, transports }
        await expect(gateway.runStudioDurableIntent(options)).rejects.toBe(error)
        if (journalStore) {
          expect(await journalStore.read(options.scopeKey)).toMatchObject({ status: 'uncertain' })
        }
        await expect(gateway.runStudioDurableIntent(options)).rejects.toThrow(AttemptConflictError)
        expect(transports.studioDebug.dispatchStep).toHaveBeenCalledOnce()
      }
      expect(lockNames.length).toBeGreaterThan(0)

      // Switching from Web-Locks localStorage to IndexedDB MUST keep unresolved localStorage
      // claims visible, block duplicate dispatch, and allow explicit reconciliation to clear them.
      const idbMemory = createMemoryJournalStore({ durability: 'strict' })
      const browserSpy = vi
        .spyOn(mutationJournal, 'createBrowserJournalStore')
        .mockReturnValue(idbMemory)
      try {
        const switchedStore = gateway.resolveStudioDurableJournalStore()
        expect(switchedStore).toBeDefined()
        expect(switchedStore?.durability).toBe('strict')
        expect(gateway.resolveStudioDurableJournalStore()).toBe(switchedStore)

        const unresolved = await gateway.inspectStudioUnresolvedClaim(switchedStore!, 'lost-debug')
        expect(unresolved).toMatchObject({ scopeKey: 'lost-debug', status: 'uncertain' })
        expect(await gateway.listUnresolvedStudioClaims(switchedStore!, 'lost-')).toHaveLength(1)

        const dupTransports = ports()
        await expect(
          gateway.runStudioDurableIntent({
            intent: step,
            scopeKey: 'lost-debug',
            transports: dupTransports,
          }),
        ).rejects.toThrow(AttemptConflictError)
        expect(dupTransports.studioDebug.dispatchStep).not.toHaveBeenCalled()

        // Explicit operator reconciliation clears the transitioned localStorage claim and unblocks fresh writes.
        expect(
          await gateway.reconcileStudioDurableClaim({
            store: switchedStore!,
            scopeKey: 'lost-debug',
            attemptId: unresolved!.attemptId,
            verdict: 'absent',
            message: 'Verified absent in JD Edwards after storage upgrade.',
          }),
        ).toBe(true)
        expect(await gateway.inspectStudioUnresolvedClaim(switchedStore!, 'lost-debug')).toBe(
          undefined,
        )
        const freshTransports = ports()
        await gateway.runStudioDurableIntent({
          intent: step,
          scopeKey: 'lost-debug',
          transports: freshTransports,
        })
        expect(freshTransports.studioDebug.dispatchStep).toHaveBeenCalledOnce()
      } finally {
        browserSpy.mockRestore()
      }

      // If Web Locks disappear after store acquisition, writes fail closed with CheckpointWriteError.
      Object.defineProperty(nav, 'locks', {
        value: undefined,
        configurable: true,
        writable: true,
      })
      await expect(
        gateway.runStudioDurableIntent({
          intent: step,
          scopeKey: 'lost-debug-locks-gone',
          journalStore: resolvedStore,
          transports: ports(),
        }),
      ).rejects.toThrow(CheckpointWriteError)
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        value: previousStorage,
        configurable: true,
        writable: true,
      })
      if (previousLocks) {
        Object.defineProperty(nav, 'locks', previousLocks)
      } else {
        delete nav['locks']
      }
    }
  })

  it('keeps unconfirmed Studio receipts and post-acknowledgement storage failures blocking', async () => {
    const transports = ports()
    transports.studioImport.stageImportFile.mockResolvedValue({ ...receipt, uploadComplete: false })
    transports.studioImport.commitStagedImport.mockResolvedValue(['A', 'C'])
    transports.studioDebug.dispatchStep.mockRejectedValue(new Error('Disconnected'))
    for (const intent of [stage, commit, step]) {
      const journalStore = createMemoryJournalStore()
      const options = { intent, transports, scopeKey: intent.kind, journalStore }
      await expect(gateway.runStudioDurableIntent(options)).rejects.toThrow(OutcomeUnknownError)
      expect(await journalStore.read(intent.kind)).toMatchObject({ status: 'uncertain' })
      await expect(gateway.runStudioDurableIntent(options)).rejects.toThrow(AttemptConflictError)
    }
    const journalStore = createFaultyJournalStore(createMemoryJournalStore(), {
      killBeforeSettle: true,
    })
    const options = { intent: step, scopeKey: 'lost-receipt', journalStore, transports: ports() }
    await expect(gateway.runStudioDurableIntent(options)).rejects.toThrow(OutcomeUnknownError)
    await expect(gateway.runStudioDurableIntent(options)).rejects.toThrow(AttemptConflictError)
    expect(options.transports.studioDebug.dispatchStep).toHaveBeenCalledOnce()
  })

  it('sends nothing when Studio cannot checkpoint or admission expires', async () => {
    const transports = ports()
    const journalStore = createFaultyJournalStore(createMemoryJournalStore(), { failClaim: true })
    const options = { intent: step, scopeKey: 'not-sent', transports }
    await expect(gateway.runStudioDurableIntent({ ...options, journalStore })).rejects.toThrow(
      CheckpointWriteError,
    )
    await expect(
      gateway.runStudioDurableIntent({
        ...options,
        journalStore: createMemoryJournalStore(),
        admit: () => false,
      }),
    ).rejects.toMatchObject({ dispatch: 'not-sent' })
    expect(transports.studioDebug.dispatchStep).not.toHaveBeenCalled()
  })

  it('A14-5: defers studioLifecycleWrite permit consumption until beforeSend after baseline reads', async () => {
    const baselineGate = Promise.withResolvers<void>()
    let ticketCurrent = true
    const postSpy = vi.fn()
    const onHandoffCommitted = vi.fn()
    const lifecycleClient = {
      supportsDispatchBarrier: true as const,
      reserveUdo: vi.fn(),
      unreserveUdo: vi.fn(),
      saveUdo: vi.fn(
        async (
          _udoType: string,
          _doc: unknown,
          _subType?: string,
          options?: { readonly beforeSend?: (() => void) | undefined },
        ) => {
          expect(onHandoffCommitted).not.toHaveBeenCalled()
          await baselineGate.promise
          options?.beforeSend?.()
          postSpy()
          return {
            omwObjectName: 'ORCH_1',
            lifecycle: 'personal',
            newFingerprint: 'fp2',
            message: 'ok',
          }
        },
      ),
      saveAsUdo: vi.fn(),
      requestPublish: vi.fn(),
      updateNote: vi.fn(),
      deleteNote: vi.fn(),
    }
    const journalStore = createMemoryJournalStore()
    const scopeKey = gateway.studioScopeKey({
      kind: 'studioLifecycleWrite',
      endpoint: 'https://ais.example.com',
      environment: 'JDV920',
      username: 'JDE',
      targetId: 'ORCH_1',
      detail: 'ORCH',
    })
    const pendingSave = gateway.runStudioDurableIntent({
      scopeKey,
      journalStore,
      releaseOnTerminal: true,
      admit: () => ticketCurrent,
      intent: {
        kind: 'studioLifecycleWrite',
        action: 'save',
        udoType: 'ORCH',
        omwObjectName: 'ORCH_1',
        environment: 'JDV920',
        draftFingerprint: 'fp1',
      },
      transports: {
        studioLifecycle: {
          client: lifecycleClient,
          args: ['ORCH', { omwObjectName: 'ORCH_1' }],
          isNotSent: () => false,
        },
        onHandoffCommitted,
      },
    })
    await vi.waitFor(() => expect(lifecycleClient.saveUdo).toHaveBeenCalledOnce())
    expect(onHandoffCommitted).not.toHaveBeenCalled()
    ticketCurrent = false
    baselineGate.resolve()
    await expect(pendingSave).rejects.toMatchObject({ dispatch: 'not-sent' })
    expect(onHandoffCommitted).not.toHaveBeenCalled()
    expect(postSpy).not.toHaveBeenCalled()
    expect(await gateway.inspectStudioUnresolvedClaim(journalStore, scopeKey)).toBeUndefined()
  })

  it('A14-6: surfaces and reconciles quarantined localStorage fallback records after IDB upgrade', async () => {
    const lsMap = new Map<string, string>()
    const fakeStorage = {
      get length() {
        return lsMap.size
      },
      key: (index: number) => [...lsMap.keys()][index] ?? null,
      getItem: (key: string) => lsMap.get(key) ?? null,
      setItem: (key: string, value: string) => {
        lsMap.set(key, value)
      },
      removeItem: (key: string) => {
        lsMap.delete(key)
      },
    }
    const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const nav = globalThis.navigator as unknown as Record<string, unknown>
    const previousLocks = Object.getOwnPropertyDescriptor(nav, 'locks')
    Object.defineProperty(globalThis, 'localStorage', { value: fakeStorage, configurable: true })
    Object.defineProperty(nav, 'locks', {
      value: {
        request: async (
          _n: string,
          optOrCb: unknown,
          maybeCb?: (lock: unknown) => Promise<unknown>,
        ) => {
          const cb =
            typeof optOrCb === 'function'
              ? (optOrCb as (lock: unknown) => Promise<unknown>)
              : maybeCb!
          return cb({})
        },
      },
      configurable: true,
      writable: true,
    })
    const blankInput = {
      endpoint: 'https://ais.example.com',
      environment: 'JDV920',
      username: 'JDE',
      udoType: 'ORCH',
    }
    const scopeKey = gateway.studioBlankCreationScopeKey(blankInput)
    lsMap.set(
      `e1.studio.cas-journal.v1::${scopeKey}`,
      JSON.stringify({ value: '{"schemaVersion":0,"corrupt":true}', revision: 'rev-q1' }),
    )
    const idbMemory = createMemoryJournalStore({ durability: 'strict' })
    const browserSpy = vi
      .spyOn(mutationJournal, 'createBrowserJournalStore')
      .mockReturnValue(idbMemory)
    try {
      const store = gateway.resolveStudioDurableJournalStore()!
      const inspected = await gateway.inspectStudioUnresolvedClaim(store, scopeKey)
      expect(inspected).toMatchObject({ scopeKey, status: 'quarantined' })
      expect(await gateway.inspectStudioBlankCreationClaim(store, blankInput)).toMatchObject({
        scopeKey,
        status: 'quarantined',
      })
      expect(await gateway.listUnresolvedStudioClaims(store)).toEqual([
        expect.objectContaining({ scopeKey, status: 'quarantined' }),
      ])

      const blockedTransports = ports()
      await expect(
        gateway.runStudioDurableIntent({ intent: step, scopeKey, transports: blockedTransports }),
      ).rejects.toThrow(AttemptConflictError)
      expect(blockedTransports.studioDebug.dispatchStep).not.toHaveBeenCalled()

      expect(
        await gateway.reconcileStudioDurableClaim({
          store,
          scopeKey,
          attemptId: inspected!.attemptId,
          verdict: 'absent',
          message: 'Checked JD Edwards and cleared quarantined fallback record.',
        }),
      ).toBe(true)
      expect(await gateway.inspectStudioUnresolvedClaim(store, scopeKey)).toBeUndefined()

      const freshTransports = ports()
      await gateway.runStudioDurableIntent({ intent: step, scopeKey, transports: freshTransports })
      expect(freshTransports.studioDebug.dispatchStep).toHaveBeenCalledOnce()
    } finally {
      browserSpy.mockRestore()
      if (previousStorage) {
        Object.defineProperty(globalThis, 'localStorage', previousStorage)
      }
      if (previousLocks) {
        Object.defineProperty(nav, 'locks', previousLocks)
      } else {
        delete nav['locks']
      }
    }
  })
})
