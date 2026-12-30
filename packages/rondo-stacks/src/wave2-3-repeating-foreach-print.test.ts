import { JdeError } from '@tamesystems/jde-wire'
import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it } from 'vite-plus/test'

import { journalRunTokenOf } from './session-transactions.ts'
import { type StackRuntimeEnv } from './bulk-recovery.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function createPickPackSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'wave2-3-pickpack', title: 'Pick Pack' },
    orchestrations: {
      createPallet: {
        name: 'ORCH_CREATE_PALLET',
        label: 'Create Pallet',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
      packLines: {
        name: 'ORCH_PACK_LINES',
        label: 'Pack Lines',
        mode: 'mutation',
        inputFormat: 'repeating',
        detailName: 'PackLines',
        maxPayloadBytes: 16_384,
      },
    },
    transactions: {
      commitPickPack: {
        label: 'Commit Pick Pack',
        steps: [
          {
            id: 'createPallets',
            label: 'Create Pallets',
            kind: 'forEach',
            rowsPath: 'pallets',
            itemKeyFields: ['tempPalletId'],
            binding: 'createPallet',
            inputs: {
              shipmentId: { $state: 'shipmentId' },
              tempPalletId: { $item: 'tempPalletId' },
            },
            tempIdField: 'tempPalletId',
            serverIdPath: 'palletNumber',
          },
          {
            id: 'packPallets',
            label: 'Pack Pallet Lines',
            kind: 'forEach',
            rowsPath: 'pallets',
            itemKeyFields: ['tempPalletId'],
            parentStepId: 'createPallets',
            parentKeyField: 'tempPalletId',
            parentIdField: 'tempPalletId',
            childRowsPath: 'stagedLines',
            binding: 'packLines',
            inputs: {
              palletNumber: { $item: '__parentServerId' },
            },
            repeatingInputs: {
              item: { $item: 'item' },
              qty: { $item: 'qty' },
            },
          },
          {
            id: 'printPalletLabel',
            label: 'Print Pallet Labels',
            kind: 'printLabel',
            zplTemplate: '^XA^FD{{state.shipmentId}}^XZ',
            copies: 1,
          },
        ],
      },
    },
    initialState: {
      shipmentId: 'SHP-900',
      pallets: [{ tempPalletId: 'TMP-1' }, { tempPalletId: 'TMP-2' }],
      stagedLines: [
        { tempPalletId: 'TMP-1', item: '00240118', qty: 4 },
        { tempPalletId: 'TMP-2', item: '00240119', qty: 6 },
      ],
    },
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

describe('Wave 2.3: Repeating byte caps, bounded forEach with parent container IDs, and recoverable printLabel', () => {
  it('blocks repeating orchestration calls before dispatch when maxRows or UTF-8 maxBytes is exceeded', async () => {
    let calls = 0
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wave2-3-caps', title: 'Repeating Caps' },
      orchestrations: {
        packShipment: {
          name: 'ORCH_PACK_SHIPMENT',
          label: 'Pack Shipment',
          mode: 'mutation',
          inputFormat: 'repeating',
          detailName: 'Lines',
          maxPayloadBytes: 240,
        },
      },
      initialState: {
        shipmentId: 'SHP-100',
        lines: [
          { item: '00240118', note: 'café-description-001', qty: 2 },
          { item: '00240119', note: 'café-description-002', qty: 3 },
          { item: '00240120', note: 'café-description-003', qty: 4 },
        ],
      },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        async invoke() {
          calls += 1
          return { jde__status: 'SUCCESS' }
        },
      },
    }

    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv('caps', { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    session.startCurrentCard()

    // Exceeds maxPayloadBytes (240): blocked before sending!
    const byteBlocked = await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'packShipment',
        inputs: { shipmentId: { $state: 'shipmentId' } },
        repeatingRowsPath: 'lines',
        repeatingInputs: {
          item: { $item: 'item' },
          note: { $item: 'note' },
          qty: { $item: 'qty' },
        },
      },
    ])
    expect(byteBlocked).toBe('halted')
    expect(calls).toBe(0)
    expect(session.snapshot.notice?.headline).toContain('payload too large')

    // Exceeds action-level maxRows (2): blocked before sending!
    const rowBlocked = await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'packShipment',
        inputs: { shipmentId: { $state: 'shipmentId' } },
        repeatingRowsPath: 'lines',
        repeatingInputs: { item: { $item: 'item' } },
        maxRows: 2,
        maxBytes: 16_384,
      },
    ])
    expect(rowBlocked).toBe('halted')
    expect(calls).toBe(0)
    expect(session.snapshot.notice?.guidance).toContain('exceeding the 2-row limit')

    // Within both caps: succeeds!
    const ok = await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'packShipment',
        inputs: { shipmentId: { $state: 'shipmentId' } },
        repeatingRowsPath: 'lines',
        repeatingInputs: { item: { $item: 'item' } },
        maxRows: 5,
        maxBytes: 16_384,
      },
    ])
    expect(ok).toBe('completed')
    expect(calls).toBe(1)
  })

  it('chains parent container temp->server ID mapping across bounded forEach steps and reprints failed printLabel without re-posting', async () => {
    const dispatched: { readonly name: string; readonly payload: unknown }[] = []
    let failSecondPack = true
    let failPrinter = true
    const printedZpl: string[] = []

    const spec = createPickPackSpec()

    const baseEnv = createMemoryStackRuntimeEnv('pickpack', { effectMode: 'live' })
    const env: StackRuntimeEnv = {
      ...baseEnv,
      labelPrinter: {
        async printZpl(req) {
          if (failPrinter) {
            throw new JdeError('network', {
              dispatch: 'not-sent',
              message: 'Bluetooth printer offline',
            })
          }
          printedZpl.push(req.zpl)
          return { acknowledged: true }
        },
      },
    }

    let palletSeq = 700
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        async invoke(name, payload) {
          dispatched.push({ name, payload })
          if (name === 'ORCH_CREATE_PALLET') {
            palletSeq += 1
            return { jde__status: 'SUCCESS', palletNumber: `PLT-${palletSeq}` }
          }
          if (name === 'ORCH_PACK_LINES' && failSecondPack && dispatched.length === 4) {
            failSecondPack = false
            throw new OutcomeUnknownError('Wi-Fi dropped mid-pallet 2')
          }
          return { jde__status: 'SUCCESS' }
        },
      },
    }

    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)
    session.startCurrentCard()

    // 1. Run transaction: creates PLT-701 & PLT-702, packs PLT-701, drops mid-pack on PLT-702 -> paused_unconfirmed!
    const run1 = await session.runTransaction('commitPickPack')
    expect(run1).toBeDefined()
    expect(run1!.status).toBe('paused_unconfirmed')
    expect(dispatched).toHaveLength(4)
    expect(JSON.stringify(dispatched[2]!.payload)).toContain('PLT-701')
    expect(JSON.stringify(dispatched[2]!.payload)).toContain('00240118')
    expect(JSON.stringify(dispatched[3]!.payload)).toContain('PLT-702')
    expect(JSON.stringify(dispatched[3]!.payload)).toContain('00240119')

    // Mutate live state: resuming MUST still use the frozen unit payload for TMP-2!
    session.setState('stagedLines', [])

    // 2. Explicit retry dispatches ONLY TMP-2; printPalletLabel fails -> pauses at step 2 while ALL JDE steps stay succeeded!
    const run2 = await session.resolveUnconfirmedJournalStep(
      run1!.runId,
      'explicit-retry',
      undefined,
      { expectedToken: journalRunTokenOf(run1!) },
    )
    expect(run2).toBeDefined()
    expect(run2!.status).toBe('paused_failed')
    expect(run2!.currentStepIndex).toBe(2)
    expect(run2!.steps[0]!.status).toBe('confirmed')
    expect(run2!.steps[1]!.status).toBe('confirmed')
    expect(run2!.steps[2]!.status).toBe('rejected')
    expect(dispatched).toHaveLength(5)
    expect(JSON.stringify(dispatched[4]!.payload)).toContain('PLT-702')
    expect(JSON.stringify(dispatched[4]!.payload)).toContain('00240119')

    // 3. Reconnect Bluetooth printer and resume: ONLY printLabel runs — zero duplicate JDE calls!
    failPrinter = false
    const run3 = await session.resumeJournalRun(run1!.runId)
    expect(run3!.status).toBe('completed')
    expect(dispatched).toHaveLength(5)
    expect(printedZpl).toEqual(['^XA^FDSHP-900^XZ'])
  })

  it('halts a transaction freshness step cleanly before any mutation step executes', async () => {
    let writeCalls = 0
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wave2-3-tx-freshness', title: 'Tx Freshness' },
      orchestrations: {
        getLines: {
          name: 'ORCH_GET_LINES',
          label: 'Get Lines',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'rows',
        },
        postWrite: {
          name: 'ORCH_POST_WRITE',
          label: 'Post Write',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      transactions: {
        safePost: {
          label: 'Safe Post',
          steps: [
            {
              id: 'checkFresh',
              label: 'Verify Live Qty',
              kind: 'freshness',
              binding: 'getLines',
              inputs: {},
              stagedRowsPath: 'staged',
              keys: ['item'],
              expect: [{ field: 'openQty', mode: 'eq' }],
            },
            {
              id: 'doWrite',
              label: 'Post',
              kind: 'orchestration',
              binding: 'postWrite',
              inputs: {},
            },
          ],
        },
      },
      initialState: { staged: [{ item: '00240118', openQty: 10 }] },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }

    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        async invoke(name) {
          if (name === 'ORCH_GET_LINES') {
            return { rows: [{ item: '00240118', openQty: 4 }] }
          }
          writeCalls += 1
          return { jde__status: 'SUCCESS' }
        },
      },
    }

    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv('tx-fresh', { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    session.startCurrentCard()

    const run = await session.runTransaction('safePost')
    expect(run?.status).toBe('paused_failed')
    expect(run?.currentStepIndex).toBe(0)
    expect(writeCalls).toBe(0)
  })

  it('rejects forEach items missing required itemKeyFields before journaling or dispatching', async () => {
    let calls = 0
    const spec = createPickPackSpec()
    const badSpec: StackSpec = {
      ...spec,
      initialState: {
        ...spec.initialState,
        pallets: [{ tempPalletId: '   ' }],
      },
    }
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        async invoke() {
          calls += 1
          return { jde__status: 'SUCCESS', palletNumber: 'PLT-999' }
        },
      },
    }
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv('tx-blank-key', { effectMode: 'live' }),
    )
    session.sync(badSpec, e1)
    session.startCurrentCard()

    const run = await session.runTransaction('commitPickPack')
    expect(calls).toBe(0)
    expect(run?.status).toBe('paused_failed')
    expect(run?.steps[0]?.subUnits ?? []).toEqual([])
    expect(run?.steps[0]?.message).toContain('missing required key field(s)')
  })
})
