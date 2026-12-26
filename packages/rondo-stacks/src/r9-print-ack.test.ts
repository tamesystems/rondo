import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { describe, expect, it, vi } from 'vite-plus/test'

import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function buildPrintSpec(
  transactional: boolean,
  printStep?: { zplTemplate: string; copies: number },
): StackSpec {
  const spec: StackSpec = {
    version: 1,
    meta: { id: 'r9-print', title: 'Print Labels', targets: ['android'] },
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
  if (transactional) {
    return {
      ...spec,
      transactions: {
        printTx: {
          label: 'Print Transaction',
          steps: [
            {
              id: 'printStep',
              label: 'Pallet Tag',
              kind: 'printLabel',
              zplTemplate: '^XA^FD{{state.item}}^FS^XZ',
              copies: 1,
              ...printStep,
            },
          ],
        },
      },
    }
  }
  return spec
}

function makeE1(): EnterpriseOne {
  return {
    user: { userId: 'OP1', environment: 'JDP920' },
    client: createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' })).client,
  }
}

describe('R9 item 24 — truthful label print status', () => {
  it('reports transport-only handoff as Sent to printer (not confirmed), never Printed', async () => {
    const env = {
      ...createMemoryStackRuntimeEnv('r9-print-transport-only', { effectMode: 'live' }),
      labelPrinter: {
        printZpl: async () => ({ acknowledged: false }),
      },
    }
    const session = new StackSession(() => {}, env)
    session.sync(buildPrintSpec(false), makeE1())

    await session.runActions([
      {
        type: 'printLabel',
        label: 'Pallet Tag',
        format: 'zpl',
        zplTemplate: '^XA^FD{{state.item}}^FS^XZ',
        copies: 1,
      },
    ])

    const notice = session.snapshot.notice
    expect(notice?.headline).not.toContain('Printed')
    expect(`${notice?.headline ?? ''} ${notice?.guidance ?? ''}`).toContain(
      'Sent to printer (not confirmed)',
    )
  })

  it('reports Printed only when the printer acknowledged the job', async () => {
    const env = {
      ...createMemoryStackRuntimeEnv('r9-print-acknowledged', { effectMode: 'live' }),
      labelPrinter: {
        printZpl: async () => ({ acknowledged: true }),
      },
    }
    const session = new StackSession(() => {}, env)
    session.sync(buildPrintSpec(false), makeE1())

    await session.runActions([
      {
        type: 'printLabel',
        label: 'Pallet Tag',
        format: 'zpl',
        zplTemplate: '^XA^FD{{state.item}}^FS^XZ',
        copies: 1,
      },
    ])

    expect(session.snapshot.notice?.headline).toBe('Printed "Pallet Tag"')
  })

  it('sends and journals the inline transaction quantity and reports it in the step message', async () => {
    const store = createMemoryJournalStore({ durability: 'strict' })
    const printZpl = vi.fn(async () => ({ acknowledged: true }))
    const claim = vi.spyOn(store, 'claim')
    const session = new StackSession(() => {}, {
      ...createMemoryStackRuntimeEnv('tx-quantity', { effectMode: 'live' }),
      journalStore: store,
      labelPrinter: { printZpl },
    })
    session.sync(buildPrintSpec(true, { zplTemplate: '^XA^PQ2^XZ', copies: 5 }), makeE1())
    const run = await session.runTransaction('printTx')
    expect(printZpl).toHaveBeenCalledWith(expect.objectContaining({ copies: 2, zpl: '^XA^PQ2^XZ' }))
    expect(claim).toHaveBeenCalledWith(
      expect.objectContaining({
        scopeKey: expect.stringMatching(/^v2\|tx-print\|/),
        payload: expect.objectContaining({ copies: 2 }),
      }),
    )
    expect(run?.stepOutputs['printStep']).toEqual({ printed: true, copies: 2, zpl: '^XA^PQ2^XZ' })
    expect(run?.steps[0]?.message).toBe('Printed 2 label copy/copies for "Pallet Tag".')
    session.dispose()
  })

  it('blocks a preview-mode print transaction before execution with a simulated-blocked notice', async () => {
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv('tx-preview', { effectMode: 'preview' }),
    )
    session.sync(buildPrintSpec(true, { zplTemplate: '^XA^PQ2^XZ', copies: 5 }), makeE1())
    const run = await session.runTransaction('printTx')
    expect(run).toBeUndefined()
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.headline).toContain('Blocked (simulated)')
    session.dispose()
  })

  it('halts a live transaction print step as failed when no physical printer driver is configured', async () => {
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv('tx-live-no-printer', { effectMode: 'live' }),
    )
    session.sync(buildPrintSpec(true, { zplTemplate: '^XA^PQ2^XZ', copies: 5 }), makeE1())
    const run = await session.runTransaction('printTx')
    expect(run?.status).toBe('paused_failed')
    expect(run?.steps[0]?.status).toBe('rejected')
    expect(run?.steps[0]?.message).toContain(
      'No physical label printer is connected for live print step "Pallet Tag".',
    )
    expect(run?.stepOutputs['printStep']).toBeUndefined()
    session.dispose()
  })

  it('halts an over-cap transaction quantity before a print claim or printer call', async () => {
    const store = createMemoryJournalStore({ durability: 'strict' })
    const claim = vi.spyOn(store, 'claim')
    const printZpl = vi.fn(async () => ({ acknowledged: true }))
    const session = new StackSession(() => {}, {
      ...createMemoryStackRuntimeEnv('tx-over-cap', { effectMode: 'live' }),
      journalStore: store,
      labelPrinter: { printZpl },
    })
    session.sync(buildPrintSpec(true, { zplTemplate: '^XA^PQ51^XZ', copies: 1 }), makeE1())
    const run = await session.runTransaction('printTx')
    expect(run?.status).toBe('paused_failed')
    expect(run?.steps[0]).toMatchObject({
      status: 'rejected',
      attempts: 1,
      message: 'Set the label template quantity to a number from 1 to 50.',
    })
    expect(run?.steps[0]?.scopeKey).toBeUndefined()
    expect(run?.steps[0]?.attemptId).toBeUndefined()
    expect(claim).not.toHaveBeenCalledWith(
      expect.objectContaining({ scopeKey: expect.stringMatching(/^v2\|tx-print\|/) }),
    )
    expect(printZpl).not.toHaveBeenCalled()
    session.dispose()
  })

  it('does not complete a transaction print step without printer acknowledgement', async () => {
    const env = {
      ...createMemoryStackRuntimeEnv('r9-print-tx-unacknowledged', { effectMode: 'live' }),
      labelPrinter: {
        printZpl: async () => ({ acknowledged: false }),
      },
    }
    const session = new StackSession(() => {}, env)
    session.sync(buildPrintSpec(true), makeE1())

    const run = await session.runTransaction('printTx')
    expect(run?.status).toBe('paused_unconfirmed')
    const stepMessage = run?.steps[0]?.message ?? ''
    expect(stepMessage).not.toContain('Printed')
    expect(stepMessage).toContain('Sent to printer (not confirmed)')
  })

  it('pauses a transaction for reconciliation when the acknowledgement is the string "false"', async () => {
    const printZpl = vi.fn().mockResolvedValue({ acknowledged: 'false' })
    const env = {
      ...createMemoryStackRuntimeEnv('r9-print-tx-malformed', { effectMode: 'live' }),
      labelPrinter: { printZpl },
    }
    const session = new StackSession(() => {}, env)
    session.sync(buildPrintSpec(true), makeE1())
    expect((await session.runTransaction('printTx'))?.status).toBe('paused_unconfirmed')
    expect(printZpl).toHaveBeenCalledTimes(1)
    session.dispose()
  })

  it('completes a transaction print step when the printer acknowledged the job', async () => {
    const env = {
      ...createMemoryStackRuntimeEnv('r9-print-tx-acknowledged', { effectMode: 'live' }),
      labelPrinter: {
        printZpl: async () => ({ acknowledged: true }),
      },
    }
    const session = new StackSession(() => {}, env)
    session.sync(buildPrintSpec(true), makeE1())

    const run = await session.runTransaction('printTx')
    expect(run?.status).toBe('completed')
  })
})
