import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { describe, expect, it, vi } from 'vite-plus/test'

import { createMemoryStackRuntimeEnv } from './bulk-recovery.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'

function buildPrintSpec(transactional: boolean): StackSpec {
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
