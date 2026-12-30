import { readFileSync } from 'node:fs'

import {
  AttemptConflictError,
  attestAttempt,
  JOURNAL_RECORD_VERSION,
} from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
  isOfflineExecutionEnvelope,
  isSessionExecutionEnvelope,
  isTransactionExecutionEnvelope,
  verifyOfflineExecutionEnvelope,
  verifyTransactionExecutionEnvelope,
  type OfflineExecutionEnvelope,
  type SessionExecutionEnvelope,
  type TransactionExecutionEnvelope,
} from './execution-envelope.ts'
import {
  FORMAT_EVOLUTION_VERSIONS,
  FORMAT_MIGRATIONS,
  migrateFormatRecord,
  type FormatMigrationRegistry,
} from './format-evolution.ts'
import { inspectJournalRunsAsync, readJournalRunsAsync } from './mutation-journal.ts'
import {
  flushOfflineQueueAsync,
  offlineItemScopeKey,
  readOfflineQueueAsync,
  type OfflineQueueEntry,
} from './offline-queue.ts'
import { loadScopeProjectedRunsAsync, runPlanScopeKey, type PersistedRunPlan } from './run-plan.ts'
import { recoverProjectedRunsForSpecAsync } from './run-store.ts'
import { parseStackSpec, type StackSpec } from './spec.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'
import type { JournalRecord } from '@tamesystems/durable-effects'
import type { StackRuntimeEnv } from './bulk-recovery.ts'

const RECOVERY_NOW = 1_780_000_100_000
const SCOPE = { stackId: 'format-evolution', branchPlant: '00030' }

function fixture<T>(name: string): T {
  const raw = readFileSync(
    new URL(`../../../fixtures/format-evolution/${name}`, import.meta.url),
    'utf8',
  )
  return JSON.parse(raw) as T
}

function makeEnv(store: ReturnType<typeof createMemoryJournalStore>): StackRuntimeEnv {
  let clock = RECOVERY_NOW
  return {
    ...createMemoryStackRuntimeEnv('r13-a5-format-evolution', { effectMode: 'live' }),
    journalStore: store,
    mutationDurability: 'strict',
    now: () => {
      clock += 10
      return clock
    },
  }
}

function seedReleasedRecords(store: ReturnType<typeof createMemoryJournalStore>): void {
  const journal = fixture<JournalRecord>('journal-record.v1.json')
  const plan = fixture<PersistedRunPlan>('persisted-run-plan.v2.json')
  const offlineEntry = fixture<OfflineQueueEntry>('offline-queue-entry.v2.json')
  store.seedRawRecord(journal.scopeKey, JSON.stringify(journal))
  store.seedRawData(runPlanScopeKey(SCOPE, plan.runId), JSON.stringify(plan))
  store.seedRawData(offlineItemScopeKey(SCOPE, offlineEntry.id), JSON.stringify(offlineEntry))
}

function parseFixtureSpec(): StackSpec {
  const parsed = parseStackSpec(fixture('stack-spec.v1.json'))
  if (!parsed.ok) {
    throw new Error(`Expected frozen spec to parse: ${parsed.errors.join('; ')}`)
  }
  return parsed.spec
}

function assertFrozenEnvelopes(spec: StackSpec): SessionExecutionEnvelope {
  const session = fixture<SessionExecutionEnvelope>('execution-envelope.session.v2.json')
  const offline = fixture<OfflineExecutionEnvelope>('execution-envelope.offline.v2.json')
  const transaction = fixture<TransactionExecutionEnvelope>(
    'execution-envelope.transaction.v2.json',
  )
  expect(isSessionExecutionEnvelope(session)).toBe(true)
  expect(isOfflineExecutionEnvelope(offline)).toBe(true)
  expect(isTransactionExecutionEnvelope(transaction)).toBe(true)
  expect(
    verifyTransactionExecutionEnvelope({
      persisted: transaction,
      transactionId: 'receiveOrder',
      spec,
      currentEnvelope: session,
    }),
  ).toEqual({ ok: true })
  expect(
    verifyOfflineExecutionEnvelope({
      persisted: offline,
      bindingKey: 'postOrder',
      spec,
      currentEnvelope: session,
    }),
  ).toEqual({ ok: true })
  return session
}

function requireLoadedRuns(
  loaded: Awaited<ReturnType<typeof loadScopeProjectedRunsAsync>>,
): Extract<Awaited<ReturnType<typeof loadScopeProjectedRunsAsync>>, { status: 'ok' }> {
  if (loaded.status !== 'ok') {
    throw new Error(`Expected frozen fixtures to project cleanly, got ${loaded.status}`)
  }
  return loaded
}

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be present`)
  }
  return value
}

async function assertLiveJournalProjection(
  store: ReturnType<typeof createMemoryJournalStore>,
  env: StackRuntimeEnv,
  journal: JournalRecord,
  plan: PersistedRunPlan,
): Promise<void> {
  const persistedClaim = requireValue(await store.read(journal.scopeKey), 'persisted claim')
  expect(persistedClaim.schemaVersion).toBe(1)
  expect(persistedClaim.status).toBe('pending')
  expect(persistedClaim.attemptId).toBe(journal.attemptId)
  expect(persistedClaim.revision).toBe(journal.revision)

  const inspected = await inspectJournalRunsAsync(SCOPE, env)
  expect(inspected.status).toBe('ok')
  const liveRuns = await readJournalRunsAsync(SCOPE, env)
  const liveRun = requireValue(
    liveRuns.find((run) => run.runId === plan.runId),
    'live run',
  )
  expect(liveRun.specId).toBe('format-evolution')
  expect(liveRun.status).toBe('running')
  const inFlightStep = requireValue(
    liveRun.steps.find((step) => step.stepId === 'postOrder'),
    'in-flight step',
  )
  expect(inFlightStep.status).toBe('pending')
  expect(inFlightStep.scopeKey).toBe(journal.scopeKey)
  expect(inFlightStep.attemptId).toBe(journal.attemptId)
  expect(inFlightStep.revision).toBe(journal.revision)

  const loaded = requireLoadedRuns(await loadScopeProjectedRunsAsync(SCOPE, store, 'live'))
  expect(loaded.plans[plan.runId]).toEqual(plan)
  expect(loaded.runs.some((run) => run.runId === plan.runId)).toBe(true)
}

async function assertRecoveredInFlight(
  env: StackRuntimeEnv,
  spec: StackSpec,
  journal: JournalRecord,
  plan: PersistedRunPlan,
): Promise<void> {
  const recovered = await recoverProjectedRunsForSpecAsync(SCOPE, env, spec)
  expect(recovered.some((run) => run.runId === plan.runId)).toBe(true)
  const recoveredRun = requireValue(
    recovered.find((run) => run.runId === plan.runId),
    'recovered run',
  )
  expect(recoveredRun.status).toBe('paused_unconfirmed')
  const interruptedStep = requireValue(
    recoveredRun.steps.find((step) => step.stepId === 'postOrder'),
    'interrupted step',
  )
  expect(interruptedStep.status).toBe('uncertain')
  expect(interruptedStep.attemptId).toBe(journal.attemptId)
  expect(interruptedStep.revision).toBe(journal.revision)
}

async function assertQueuedOfflineEntry(
  env: StackRuntimeEnv,
  offlineEntry: OfflineQueueEntry,
): Promise<void> {
  const queued = await readOfflineQueueAsync(SCOPE, env)
  expect(queued).toHaveLength(1)
  expect(requireValue(queued[0], 'queued entry')).toMatchObject({
    id: offlineEntry.id,
    specId: offlineEntry.specId,
    status: 'queued',
    attempts: 0,
    bindingKey: offlineEntry.bindingKey,
    resolvedInputs: offlineEntry.resolvedInputs,
    payload: offlineEntry.payload,
  })
}

async function assertInFlightJournalAndPlan(
  store: ReturnType<typeof createMemoryJournalStore>,
  env: StackRuntimeEnv,
  spec: StackSpec,
  journal: JournalRecord,
  plan: PersistedRunPlan,
  offlineEntry: OfflineQueueEntry,
): Promise<void> {
  await assertLiveJournalProjection(store, env, journal, plan)
  await assertRecoveredInFlight(env, spec, journal, plan)
  await assertQueuedOfflineEntry(env, offlineEntry)
}

async function assertReconcileAndFlush(
  store: ReturnType<typeof createMemoryJournalStore>,
  env: StackRuntimeEnv,
  spec: StackSpec,
  session: SessionExecutionEnvelope,
  journal: JournalRecord,
  plan: PersistedRunPlan,
  offlineEntry: OfflineQueueEntry,
): Promise<void> {
  // Operator reconciliation releases the in-flight claim without dropping the rejected step,
  // then the frozen queued command drains exactly once.
  const attested = await attestAttempt({
    store,
    token: {
      scopeKey: journal.scopeKey,
      attemptId: journal.attemptId,
      revision: journal.revision,
    },
    verdict: 'absent',
    terminal: 'retain',
    allowBestEffortMutations: false,
    clock: env.now,
    createId: () => 'rev-fe-reconciled',
  })
  expect(attested.verdict).toBe('absent')
  const afterReconcile = requireLoadedRuns(await loadScopeProjectedRunsAsync(SCOPE, store, 'live'))
  const kept = afterReconcile.runs.find((run) => run.runId === plan.runId)
  expect(kept).toBeDefined()
  expect(kept?.steps.find((step) => step.stepId === 'postOrder')?.status).toBe('rejected')

  const execute = vi.fn(async (..._args: unknown[]) => ({
    status: 'success' as const,
    message: 'Posted',
  }))
  const synced = await flushOfflineQueueAsync(SCOPE, env, execute, {
    verifyEnvelope: (entry) =>
      verifyOfflineExecutionEnvelope({
        persisted: entry.executionEnvelope,
        bindingKey: entry.bindingKey,
        spec,
        currentEnvelope: session,
      }),
  })
  expect(synced.synced).toBe(1)
  expect(synced.remaining).toEqual([])
  expect(execute).toHaveBeenCalledTimes(1)
  expect(execute.mock.calls[0]?.[0]).toMatchObject({
    id: offlineEntry.id,
    bindingKey: offlineEntry.bindingKey,
    payload: offlineEntry.payload,
  })
}

describe('R13.A5 format evolution: frozen released records and fail-closed future versions', () => {
  it('deserializes every frozen released format and operates with in-flight durable work without losing it', async () => {
    const spec = parseFixtureSpec()
    const session = assertFrozenEnvelopes(spec)
    const journal = fixture<JournalRecord>('journal-record.v1.json')
    const plan = fixture<PersistedRunPlan>('persisted-run-plan.v2.json')
    const offlineEntry = fixture<OfflineQueueEntry>('offline-queue-entry.v2.json')
    const store = createMemoryJournalStore({ durability: 'strict' })
    seedReleasedRecords(store)
    const env = makeEnv(store)
    await assertInFlightJournalAndPlan(store, env, spec, journal, plan, offlineEntry)
    await assertReconcileAndFlush(store, env, spec, session, journal, plan, offlineEntry)
  })

  it('fails closed for unknown future format versions with corrupt/quarantined refusal and zero remote dispatch', async () => {
    const specRaw = fixture<Record<string, unknown>>('stack-spec.v1.json')
    const futureSpec = { ...structuredClone(specRaw), version: 2 }
    const parsed = parseStackSpec(futureSpec)
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.errors.join(' ')).toContain('version must be 1')
    }

    const sessionFuture = {
      ...fixture<Record<string, unknown>>('execution-envelope.session.v2.json'),
      schemaVersion: 3,
    }
    const offlineFuture = {
      ...fixture<Record<string, unknown>>('execution-envelope.offline.v2.json'),
      schemaVersion: 3,
    }
    const transactionFuture = {
      ...fixture<Record<string, unknown>>('execution-envelope.transaction.v2.json'),
      schemaVersion: 3,
    }
    expect(isSessionExecutionEnvelope(sessionFuture)).toBe(false)
    expect(isOfflineExecutionEnvelope(offlineFuture)).toBe(false)
    expect(isTransactionExecutionEnvelope(transactionFuture)).toBe(false)

    const futureJournal = {
      ...fixture<Record<string, unknown>>('journal-record.v1.json'),
      schemaVersion: 2,
    } as unknown as JournalRecord
    const journalStore = createMemoryJournalStore({ durability: 'strict' })
    journalStore.seedRawRecord(futureJournal.scopeKey, JSON.stringify(futureJournal))
    const decodedJournal = await journalStore.read(futureJournal.scopeKey)
    expect(decodedJournal?.status).toBe('quarantined')
    expect(decodedJournal?.quarantineReason).toContain('Unsupported journal schemaVersion')
    await expect(
      journalStore.claim({
        scopeKey: futureJournal.scopeKey,
        attemptId: 'att-future',
        nextRevision: 'rev-future',
        payload: {},
        stepIndex: 0,
        steps: [],
        nowMs: RECOVERY_NOW,
      }),
    ).rejects.toBeInstanceOf(AttemptConflictError)

    const futurePlan = {
      ...fixture<Record<string, unknown>>('persisted-run-plan.v2.json'),
      schemaVersion: 3,
    } as unknown as PersistedRunPlan
    const planStore = createMemoryJournalStore({ durability: 'strict' })
    planStore.seedRawData(runPlanScopeKey(SCOPE, futurePlan.runId), JSON.stringify(futurePlan))
    const projected = await loadScopeProjectedRunsAsync(SCOPE, planStore, 'live')
    expect(projected.status).toBe('corrupt')
    if (projected.status === 'corrupt') {
      expect(projected.message.length).toBeGreaterThan(0)
    }
    const planEnv = makeEnv(planStore)
    const fixtureSpec = parseFixtureSpec()
    await expect(recoverProjectedRunsForSpecAsync(SCOPE, planEnv, fixtureSpec)).rejects.toThrow(
      /malformed run plan|corrupt/i,
    )

    for (const mutation of [
      (entry: Record<string, unknown>) => ({ ...entry, schemaVersion: 3 }),
      (entry: Record<string, unknown>) => ({
        ...entry,
        executionEnvelope: { ...(entry['executionEnvelope'] as object), schemaVersion: 3 },
      }),
    ]) {
      const futureEntry = mutation(
        structuredClone(fixture<Record<string, unknown>>('offline-queue-entry.v2.json')),
      ) as unknown as OfflineQueueEntry
      const offlineStore = createMemoryJournalStore({ durability: 'strict' })
      offlineStore.seedRawData(
        offlineItemScopeKey(SCOPE, futureEntry.id),
        JSON.stringify(futureEntry),
      )
      const offlineEnv = makeEnv(offlineStore)
      const quarantined = await readOfflineQueueAsync(SCOPE, offlineEnv)
      expect(quarantined).toHaveLength(1)
      expect(quarantined[0]?.status).toBe('quarantined')
      const execute = vi.fn(async (..._args: unknown[]) => ({
        status: 'success' as const,
        message: 'Posted',
      }))
      const result = await flushOfflineQueueAsync(SCOPE, offlineEnv, execute)
      expect(result.synced).toBe(0)
      expect(result.remaining[0]?.status).toBe('quarantined')
      expect(execute).not.toHaveBeenCalled()
    }
  })

  it('supports a forward-migration registry with ordered version bumps and rejects gaps', () => {
    expect(FORMAT_EVOLUTION_VERSIONS).toEqual({
      'stack-spec': 1,
      'execution-envelope': EXECUTION_ENVELOPE_SCHEMA_VERSION,
      'journal-record': JOURNAL_RECORD_VERSION,
      'persisted-run-plan': EXECUTION_ENVELOPE_SCHEMA_VERSION,
      'offline-queue-entry': EXECUTION_ENVELOPE_SCHEMA_VERSION,
    })
    expect(Object.keys(FORMAT_MIGRATIONS).sort()).toEqual(
      Object.keys(FORMAT_EVOLUTION_VERSIONS).sort(),
    )

    const stackSpec = fixture<Record<string, unknown>>('stack-spec.v1.json')
    const current = migrateFormatRecord('stack-spec', stackSpec)
    expect(current.ok).toBe(true)
    if (current.ok) {
      expect(current.fromVersion).toBe(1)
      expect(current.toVersion).toBe(1)
      expect(current.record).toEqual(stackSpec)
    }

    const simulatedNextBump: FormatMigrationRegistry = {
      'stack-spec': [
        {
          fromVersion: 1,
          toVersion: 2,
          migrate: (record) => ({
            ...record,
            meta: {
              ...(record['meta'] as Record<string, unknown>),
              migratedFromV1: true,
            },
          }),
        },
        {
          fromVersion: 2,
          toVersion: 3,
          migrate: (record) => ({
            ...record,
            meta: {
              ...(record['meta'] as Record<string, unknown>),
              migratedFromV2: true,
            },
          }),
        },
      ],
    }
    const upgraded = migrateFormatRecord('stack-spec', stackSpec, {
      currentVersion: 3,
      migrations: simulatedNextBump,
    })
    expect(upgraded.ok).toBe(true)
    if (upgraded.ok) {
      expect(upgraded.fromVersion).toBe(1)
      expect(upgraded.toVersion).toBe(3)
      expect(upgraded.record['version']).toBe(3)
      expect(upgraded.record['meta']).toMatchObject({
        id: 'format-evolution',
        migratedFromV1: true,
        migratedFromV2: true,
      })
    }
    expect(
      migrateFormatRecord('stack-spec', { ...stackSpec, version: 4 }, { currentVersion: 3 }),
    ).toEqual({ ok: false, reason: 'future-version' })
    expect(
      migrateFormatRecord('stack-spec', stackSpec, {
        currentVersion: 3,
        migrations: { 'stack-spec': [simulatedNextBump['stack-spec']![0]!] },
      }),
    ).toEqual({ ok: false, reason: 'missing-migration' })
  })
})
