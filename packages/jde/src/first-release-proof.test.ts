import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vite-plus/test'
import { z } from 'zod'

import { createAisRestClient, createTypedSender, type OrchestrationClient } from './ais.ts'
import { createRecoveryGridReconciler } from './ais-reconcile.ts'
import {
  AttemptConflictError,
  reconcileAttempt,
  runDurableEffect,
  type JournalStore,
} from './durable.ts'
import { createNodeSqliteJournalStore } from './durable-node-sqlite.ts'
import { createMemoryJournalStore } from './durable-testing.ts'
import { connectHost } from './jas.ts'
import { browseResponse, createFakeHost, createMockFetch } from './testing.ts'
import { defineOperation, isJdeError, jdeBrowseGrid, type JdeOperation } from './wire.ts'
import { jdeIdentifierSchema, jdeNamedFormAck } from './wire-zod.ts'

// Wave 1a First-Release Exit Criterion Proof:
// One shared `jde-wire` operation contract runs across TWO distinct transports:
//   1. Classic Page host (`@tamesystems/jde/jas` via injected `hostWindow`, zero global patching)
//   2. Direct AIS REST (`@tamesystems/jde/ais` via `createAisRestClient`, Android handheld-style)
// paired with `@tamesystems/jde/durable` (including real `node:sqlite` WAL+FULL).
// Under BOTH a deliberately lost ack and a malformed ack:
//   - Both settle to `uncertain` (never `confirmed` or `rejected`)
//   - Neither allows a duplicate second write (`AttemptConflictError`)
//   - Both reconcile cleanly via `recoveryGrids` read-back without ever auto-replaying.

const transferInputSchema = z.object({
  itemNumber: jdeIdentifierSchema(25),
  fromBranch: jdeIdentifierSchema(12),
  toLocation: jdeIdentifierSchema(20),
  quantity: z.number().positive(),
  referenceId: jdeIdentifierSchema(40),
})

type TransferInput = z.infer<typeof transferInputSchema>

const transferRecoveryGrid = jdeBrowseGrid('F4111', [1])

const transferOperation: JdeOperation<TransferInput, boolean> = defineOperation({
  path: 'orchestrator/ORCH_INVENTORY_TRANSFER',
  effect: 'mutation',
  encoding: 'tuples',
  inputs: transferInputSchema,
  response: jdeNamedFormAck('fs_P4113_W4113A'),
  recoveryGrids: [transferRecoveryGrid],
})

const SAMPLE_TRANSFER: TransferInput = {
  itemNumber: '00042010',
  fromBranch: '  00030',
  toLocation: 'A1-02',
  quantity: 12,
  referenceId: 'TX-2026-0001',
}

interface TransportFixture {
  readonly name: string
  readonly buildClient: (
    mode: 'lost-ack' | 'malformed-ack',
    committedRows: readonly Record<string, unknown>[],
  ) => {
    readonly client: OrchestrationClient
    readonly writeCalls: () => number
  }
  readonly buildStore: () => {
    readonly store: JournalStore
    readonly cleanup: () => Promise<void> | void
  }
}

const TRANSPORTS: readonly TransportFixture[] = [
  {
    name: 'Classic Page (jde-jas via injected hostWindow)',
    buildClient(mode, committedRows) {
      let writes = 0
      const { hostWindow } = createFakeHost({
        userId: 'E1CLERK',
        environment: 'JDV920',
        respond(callback, name) {
          if (name === 'ORCH_INVENTORY_TRANSFER') {
            writes += 1
            if (mode === 'lost-ack') {
              // Simulate dropped callback / network loss after JDE committed -> never calls back
              // (use short timeout below so OutcomeUnknownError fires deterministically).
              return
            }
            // Malformed ack: empty `{}` must NEVER count as confirmed OR rejected.
            callback(JSON.stringify({}))
            return
          }
          if (name === 'ORCH_QUERY_F4111') {
            callback(
              JSON.stringify({
                jde__status: 'SUCCESS',
                ...browseResponse('fs_DATABROWSE_F4111', committedRows, {
                  summaryRecords: committedRows.length,
                  moreRecords: false,
                }),
              }),
            )
            return
          }
          callback(JSON.stringify({ jde__status: 'ERROR' }))
        },
      })
      const e1 = connectHost({
        hostWindow,
        timeoutMs: 30,
      })
      return { client: e1.client, writeCalls: () => writes }
    },
    buildStore() {
      const store = createMemoryJournalStore({ durability: 'strict' })
      return { store, cleanup: () => undefined }
    },
  },
  {
    name: 'Direct AIS REST (jde-ais + real node:sqlite WAL+FULL)',
    buildClient(mode, committedRows) {
      let writes = 0
      const mock = createMockFetch(async ({ url }) => {
        if (url.includes('ORCH_INVENTORY_TRANSFER')) {
          writes += 1
          if (mode === 'lost-ack') {
            throw new Error('ECONNRESET after write dispatch')
          }
          return {
            status: 200,
            body: {
              // Malformed acknowledgement: missing named form & unexpected shape
              ServiceRequest1: { unexpected: true },
            },
          }
        }
        if (url.includes('ORCH_QUERY_F4111')) {
          return {
            status: 200,
            body: {
              jde__status: 'SUCCESS',
              ...browseResponse('fs_DATABROWSE_F4111', committedRows, {
                summaryRecords: committedRows.length,
                moreRecords: false,
              }),
            },
          }
        }
        return { status: 404, body: { message: 'Not found' } }
      })
      const client = createAisRestClient({
        baseUrl: 'https://ais.example.com',
        fetch: mock.fetch,
        timeoutMs: 50,
        auth: {
          mode: 'token',
          session: {
            version: 1,
            endpoint: 'https://ais.example.com/jderest',
            deviceName: 'FLOOR-TC58',
            token: 'tok-proof-123',
            user: {
              userId: 'FLOOROP',
              environment: 'JDV920',
              role: '*ALL',
            },
          },
        },
      })
      return { client, writeCalls: () => writes }
    },
    buildStore() {
      const dir = mkdtempSync(join(tmpdir(), 'transfer-proof-'))
      const store = createNodeSqliteJournalStore({ path: join(dir, 'journal.db') })
      return {
        store,
        async cleanup() {
          try {
            await store.close()
          } finally {
            rmSync(dir, { recursive: true, force: true })
          }
        },
      }
    },
  },
]

async function dispatchTransfer(
  client: OrchestrationClient,
  store: JournalStore,
  scopeKey: string,
  payload: TransferInput,
) {
  const send = createTypedSender(client)
  expect(send.fits(transferOperation, payload)).toBe(true)

  return runDurableEffect({
    store,
    scopeKey,
    payload,
    isRejectedError: (error) => isJdeError(error) && error.dispatch === 'not-sent',
    dispatch: async (_attempt, signal) => {
      try {
        const value = await send(transferOperation, payload, signal)
        return { outcome: 'confirmed' as const, output: value }
      } catch (error: unknown) {
        if (isJdeError(error) && error.code === 'rejected') {
          return { outcome: 'rejected' as const, dispatch: error.dispatch, error }
        }
        return { outcome: 'uncertain' as const, error }
      }
    },
  })
}

describe('Wave 1a first-release exit criterion proof', () => {
  for (const transport of TRANSPORTS) {
    describe(transport.name, () => {
      it.each(['lost-ack', 'malformed-ack'] as const)(
        'handles %s by settling uncertain, blocking duplicate writes, and reconciling via recoveryGrids',
        async (mode) => {
          const committedRows = [
            { F4111_DOC: '900123', F4111_LITM: '00042010', F4111_RORN: 'TX-2026-0001' },
          ]
          const { client, writeCalls } = transport.buildClient(mode, committedRows)
          const { store, cleanup } = transport.buildStore()

          try {
            const scopeKey = `JDV920:transfer:${SAMPLE_TRANSFER.referenceId}`

            // 1. First submission suffers lost-ack or malformed-ack -> MUST settle uncertain.
            const first = await dispatchTransfer(client, store, scopeKey, SAMPLE_TRANSFER)
            expect(first.outcome).toBe('uncertain')
            expect(writeCalls()).toBe(1)

            // 2. Any duplicate submission attempt MUST be blocked without touching AIS again.
            await expect(
              dispatchTransfer(client, store, scopeKey, SAMPLE_TRANSFER),
            ).rejects.toBeInstanceOf(AttemptConflictError)
            expect(writeCalls()).toBe(1)

            // 3. Reconcile via recoveryGrids read-back -> confirms original attempt cleanly.
            const reconciler = createRecoveryGridReconciler<TransferInput, { doc: string }>({
              client,
              orchestration: 'ORCH_QUERY_F4111',
              operation: transferOperation,
              buildPayload: (input) => ({
                inputs: [{ name: 'referenceId', value: input.referenceId }],
              }),
              match: (rows, input) => {
                const hit = rows.find(
                  (row) =>
                    typeof row === 'object' &&
                    row !== null &&
                    (row as Record<string, unknown>)['F4111_RORN'] === input.referenceId,
                ) as Record<string, unknown> | undefined
                return hit === undefined
                  ? false
                  : { matched: true, evidence: { doc: String(hit['F4111_DOC']) } }
              },
            })

            const reconciled = await reconcileAttempt({
              store,
              scopeKey,
              attemptId: first.record.attemptId,
              expectedRevision: first.record.revision,
              reconciler,
            })

            expect(reconciled.verdict).toBe('confirmed')
            expect(reconciled.evidence).toEqual({ doc: '900123' })
            expect(reconciled.record?.status).toBe('confirmed')
            // Still only 1 write ever dispatched!
            expect(writeCalls()).toBe(1)
          } finally {
            await cleanup()
          }
        },
      )

      it('refuses to auto-replay when recoveryGrid proves absence (releases only for new explicit attempt)', async () => {
        const { client, writeCalls } = transport.buildClient('lost-ack', [])
        const { store, cleanup } = transport.buildStore()

        try {
          const scopeKey = `JDV920:transfer:ABSENT-1`
          const first = await dispatchTransfer(client, store, scopeKey, SAMPLE_TRANSFER)
          expect(first.outcome).toBe('uncertain')
          expect(writeCalls()).toBe(1)

          const reconciler = createRecoveryGridReconciler<TransferInput>({
            client,
            orchestration: 'ORCH_QUERY_F4111',
            operation: transferOperation,
            buildPayload: (input) => ({
              inputs: [{ name: 'referenceId', value: input.referenceId }],
            }),
            match: () => false,
          })

          const reconciled = await reconcileAttempt({
            store,
            scopeKey,
            attemptId: first.record.attemptId,
            expectedRevision: first.record.revision,
            reconciler,
          })

          expect(reconciled.verdict).toBe('absent')
          expect(reconciled.record?.status).toBe('rejected')
          // Reconciliation NEVER auto-dispatches a retry.
          expect(writeCalls()).toBe(1)
        } finally {
          await cleanup()
        }
      })
    })
  }
})
