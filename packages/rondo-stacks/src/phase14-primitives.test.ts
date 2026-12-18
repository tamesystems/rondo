import { describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'

import {
  evaluateGeofence,
  formatLocationSummary,
  haversineDistanceMeters,
  parseLocationValue,
} from './geo.ts'
import { parseGs1Barcode } from './scan.ts'
import { createMemoryStackRuntimeEnv } from './bulk-recovery.ts'
import { parseStackSpec, type FormFieldSpec, type StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'

function gs1Fixture(accumulateSuffix?: string) {
  const scanField: FormFieldSpec = {
    id: 'gs1Scan',
    kind: 'scan',
    label: 'Scan Pallet Label',
    stateKey: 'rawScan',
    clearOnScan: true,
    onScan: [{ type: 'setState', key: 'afterScanRan', value: true }],
    ...(accumulateSuffix === undefined ? {} : { accumulateSuffix }),
    gs1Map: {
      '01': 'itemGtin',
      '10': 'lotNumber',
      '17': 'expiryDate',
      '37': 'quantity',
    },
  }
  const spec: StackSpec = {
    version: 1,
    meta: { id: 'gs1-receive', title: 'GS1 Receiving', targets: ['android'] },
    initialCard: 'main',
    initialState: { rawScan: '', itemGtin: '', lotNumber: '', expiryDate: '', quantity: '' },
    orchestrations: {},
    cards: [
      {
        id: 'main',
        title: 'Scan',
        blocks: [{ kind: 'form', id: 'f1', fields: [scanField], actions: [] }],
      },
    ],
  }
  return { scanField, spec }
}

describe('Phase 14 — GS1-128 composite barcode parser & GPS/geofence utilities', () => {
  it('parses both parenthesized and raw FNC1 GS1-128 composite warehouse barcodes', () => {
    const human = parseGs1Barcode('(01)00012345678905(10)LOT88A(17)261231(37)24')
    expect(human).toBeDefined()
    expect(human?.gtin).toBe('00012345678905')
    expect(human?.lot).toBe('LOT88A')
    expect(human?.expiryDate).toBe('2026-12-31')
    expect(human?.quantity).toBe('24')

    const rawFnc1 = parseGs1Barcode(']C101000123456789051726123110LOT88A\u001d3724')
    expect(rawFnc1?.gtin).toBe('00012345678905')
    expect(rawFnc1?.lot).toBe('LOT88A')
    expect(rawFnc1?.expiryDate).toBe('2026-12-31')
    expect(rawFnc1?.quantity).toBe('24')
  })

  it('auto-populates multiple JDE state fields from one GS1-128 scan via field.gs1Map', async () => {
    const { scanField, spec } = gs1Fixture()
    const e1: EnterpriseOne = { user: { userId: 'WH1' }, client: { invoke: vi.fn() } }
    const session = new StackSession(
      () => undefined,
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)

    await session.submitScan(scanField, '(01)00881234567891(10)BATCH99(17)270615(37)48')
    expect(session.snapshot.state).toMatchObject({
      rawScan: '',
      itemGtin: '00881234567891',
      lotNumber: 'BATCH99',
      expiryDate: '2027-06-15',
      quantity: '48',
    })
    expect(session.snapshot.state['__scan_class_gs1Scan']).toMatchObject({
      label: 'GS1-128',
      tone: 'success',
    })
  })

  it('maps a valid label with an omitted quantity and clears the previous quantity', async () => {
    const { scanField, spec } = gs1Fixture()
    const session = new StackSession(
      () => undefined,
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, { user: { userId: 'WH1' }, client: { invoke: vi.fn() } })
    await session.submitScan(scanField, '(01)00881234567891(10)BATCH99(17)270615(37)48')
    expect(session.snapshot.state.quantity).toBe('48')
    session.setState('afterScanRan', false)
    await session.submitScan(scanField, '(01)00012345678905(10)LOT88A(17)261231')
    expect(session.snapshot.state).toMatchObject({
      itemGtin: '00012345678905',
      lotNumber: 'LOT88A',
      expiryDate: '2026-12-31',
      quantity: '',
      __scan_class_gs1Scan: { label: 'GS1-128', tone: 'success' },
      afterScanRan: true,
    })
  })

  it.each(['(01)7(37)ABC', '(10)NEW(17)12', 'PLAIN-SKU'])(
    'keeps the previous complete mapping and flags the incomplete scan %j',
    async (raw) => {
      const { scanField, spec } = gs1Fixture()
      const session = new StackSession(
        () => undefined,
        createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
      )
      session.sync(spec, { user: { userId: 'WH1' }, client: { invoke: vi.fn() } })
      await session.submitScan(scanField, '(01)00881234567891(10)BATCH99(17)270615(37)48')
      session.setState('afterScanRan', false)
      expect(await session.submitScan(scanField, raw)).toBeUndefined()
      expect(session.snapshot.state).toMatchObject({
        itemGtin: '00881234567891',
        lotNumber: 'BATCH99',
        expiryDate: '2027-06-15',
        quantity: '48',
        afterScanRan: false,
        __scan_class_gs1Scan: {
          label: 'Incomplete GS1 scan. Scan the full label again.',
          tone: 'warning',
        },
      })
    },
  )

  it('rejects a configured whitespace-only accumulation suffix', () => {
    expect(parseStackSpec(gs1Fixture('. ').spec).ok).toBe(true)
    expect(parseStackSpec(gs1Fixture(' ').spec).ok).toBe(false)
  })

  it('computes Haversine distances, parses coordinates, and evaluates yard geofences', () => {
    const plantYard = { latitude: 39.9612, longitude: -82.9988, radiusMeters: 250 }
    const insidePoint = parseLocationValue('39.9615, -82.9985')
    expect(insidePoint).toBeDefined()
    expect(formatLocationSummary(insidePoint)).toBe('39.96150, -82.99850')

    const insideCheck = evaluateGeofence(insidePoint!, plantYard)
    expect(insideCheck.inside).toBe(true)
    expect(insideCheck.distanceMeters).toBeLessThan(100)

    const farPoint = { latitude: 40.05, longitude: -82.9988 }
    expect(haversineDistanceMeters(farPoint, plantYard)).toBeGreaterThan(9_000)
    expect(evaluateGeofence(farPoint, plantYard).inside).toBe(false)
  })
})
