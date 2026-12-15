import { describe, expect, it } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import type { StackRuntimeEnv, StackStorage } from './bulk-recovery.ts'
import {
  formatLocalizedJdeDate,
  formatLocalizedJdeNumber,
  resolveJdeLocalePreferences,
  resolveStackTranslation,
} from './i18n.ts'
import { renderZplLabel, sanitizeZplValue, type LabelPrintRequest } from './label-print.ts'
import { lintStackSpec } from './lint.ts'
import { resolveStackTargets, type StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'

function createMemoryEnv(
  storageMap: Map<string, string>,
  printed: LabelPrintRequest[],
): StackRuntimeEnv {
  let clock = 1_700_000_000_000
  const storage: StackStorage = {
    getItem: (k) => storageMap.get(k) ?? null,
    setItem: (k, v) => {
      storageMap.set(k, v)
    },
    removeItem: (k) => {
      storageMap.delete(k)
    },
  }
  return {
    effectMode: 'live',
    ownerId: 'phase11-test',
    now: () => {
      clock += 100
      return clock
    },
    locks: () => undefined,
    storage: () => storage,
    mutationDurability: 'accept-best-effort',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (h) => globalThis.clearTimeout(h),
    labelPrinter: {
      printZpl: async (req) => {
        printed.push(req)
        return { acknowledged: false }
      },
    },
  }
}

const WAREHOUSE_PHASE11_SPEC: StackSpec = {
  version: 1,
  meta: {
    id: 'global-warehouse-app',
    title: 'Warehouse Receiving',
    targets: ['e1', 'android', 'ios'],
    translations: {
      S: { title: 'Recepción de Almacén', submit: 'Registrar Recibo' },
      'fr-CA': { title: 'Réception Entrepôt' },
    },
  },
  initialCard: 'main',
  initialState: { itemNumber: 'ITEM-^XA200', lot: 'LOT~99', qty: 3 },
  orchestrations: {
    recordScan: {
      name: 'ORCH_RECORD_SCAN',
      label: 'Record Scan',
      mode: 'mutation',
      inputFormat: 'inputs',
      offlineQueueable: true,
    },
    unsafeWrite: {
      name: 'ORCH_UNSAFE_WRITE',
      label: 'Immediate GL Post',
      mode: 'mutation',
      inputFormat: 'inputs',
    },
    printReport: {
      name: 'ORCH_BI_LABEL',
      label: 'BI Publisher Label',
      mode: 'query',
      inputFormat: 'inputs',
    },
  },
  cards: [
    {
      id: 'main',
      title: 'Main',
      blocks: [
        {
          kind: 'actions',
          id: 'acts',
          buttons: [
            {
              id: 'btn-zpl',
              label: 'Print Pallet Label',
              actions: [
                {
                  type: 'printLabel',
                  label: 'Pallet Tag',
                  format: 'zpl',
                  zplTemplate:
                    '^XA^FO30,30^FD{{state.itemNumber}} / {{state.lot}} ({{user.userId}})^FS^XZ',
                  printerEndpoint: 'tcp://192.168.10.50:9100',
                  copies: { $state: 'qty' },
                },
              ],
            },
          ],
        },
      ],
    },
  ],
}

describe('Phase 11 global localization, ZPL label printing, opt-in offline queue, and iOS target', () => {
  it('formats dates and numbers from JDE userInfo and resolves LNGP/BCP-47 translations', () => {
    const dePrefs = resolveJdeLocalePreferences({
      locale: 'de-DE',
      dateFormat: 'DME',
      decimalFormat: ',',
      timeZone: 'Europe/Berlin',
    })
    expect(dePrefs.dateFormat).toBe('DMY')
    expect(formatLocalizedJdeNumber(1234.5, dePrefs, 2)).toBe('1.234,50')
    expect(formatLocalizedJdeDate('2026-12-31', dePrefs)).toBe('31/12/2026')

    const usPrefs = resolveJdeLocalePreferences({
      locale: 'en-US',
      dateFormat: 'MDY',
      decimalFormat: '.',
    })
    expect(formatLocalizedJdeNumber(1234.5, usPrefs, 2)).toBe('1,234.50')
    expect(formatLocalizedJdeDate('2026-12-31', usPrefs)).toBe('12/31/2026')

    expect(resolveStackTranslation(WAREHOUSE_PHASE11_SPEC, 'title', 'es-MX', 'Fallback')).toBe(
      'Recepción de Almacén',
    )
    expect(resolveStackTranslation(WAREHOUSE_PHASE11_SPEC, 'title', 'fr-CA', 'Fallback')).toBe(
      'Réception Entrepôt',
    )
    expect(resolveStackTranslation(WAREHOUSE_PHASE11_SPEC, 'title', 'ja-JP', 'Fallback')).toBe(
      'Fallback',
    )
  })

  it('sanitizes dynamic ZPL values, injects ^PQ copies, and dispatches printLabel actions', async () => {
    expect(sanitizeZplValue('ABC^XA~HS\n123')).toBe('ABCXAHS 123')
    const rendered = renderZplLabel(
      '^XA^FD{{state.item}}^FS^XZ',
      {
        state: { item: 'PART^99' },
        user: { userId: 'OP1' },
      },
      4,
    )
    expect(rendered).toContain('^FDPART99^FS')
    expect(rendered).toContain('^PQ4\n^XZ')

    const storageMap = new Map<string, string>()
    const printed: LabelPrintRequest[] = []
    const e1: EnterpriseOne = {
      user: { userId: 'WH_OP' },
      client: createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' })).client,
    }
    const session = new StackSession(() => {}, createMemoryEnv(storageMap, printed))
    session.sync(WAREHOUSE_PHASE11_SPEC, e1)

    await session.runActions([
      {
        type: 'printLabel',
        label: 'Pallet Tag',
        format: 'zpl',
        zplTemplate: '^XA^FD{{state.itemNumber}} / {{state.lot}} ({{user.userId}})^FS^XZ',
        printerEndpoint: 'tcp://192.168.10.50:9100',
        copies: { $state: 'qty' },
      },
    ])

    expect(printed).toHaveLength(1)
    expect(printed[0]?.copies).toBe(3)
    expect(printed[0]?.endpoint).toBe('tcp://192.168.10.50:9100')
    expect(printed[0]?.zpl).toContain('ITEM-XA200 / LOT99 (WH_OP)')
    expect(printed[0]?.zpl).toContain('^PQ3')
  })

  it('queues opt-in offline mutations FIFO, surfaces JDE rejections as conflicts, and retries explicitly', async () => {
    const storageMap = new Map<string, string>()
    const printed: LabelPrintRequest[] = []
    let failSecond = true
    const deliveredItems: string[] = []
    const e1: EnterpriseOne = {
      user: { userId: 'WH_OP' },
      client: createFakeOrchestrationClient((call) => {
        const inputs = (call.payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
        const item = inputs.find((i) => i.name === 'Item')?.value ?? ''
        if (item === 'ITEM-BAD' && failSecond) {
          return { jde__status: 'ERROR', jde__simpleMessage: 'ERROR: Lot on QA hold' }
        }
        deliveredItems.push(item)
        return { jde__status: 'SUCCESS' }
      }).client,
    }

    const session = new StackSession(() => {}, createMemoryEnv(storageMap, printed))
    session.sync(WAREHOUSE_PHASE11_SPEC, e1)

    // Refuses non-opt-in mutation!
    expect(await session.enqueueOfflineMutation('unsafeWrite', { Item: 'X' })).toBe(false)
    expect(session.snapshot.offlineQueue).toHaveLength(0)

    // Queues 2 opt-in mutations in FIFO order.
    expect(await session.enqueueOfflineMutation('recordScan', { Item: 'ITEM-OK' })).toBe(true)
    expect(await session.enqueueOfflineMutation('recordScan', { Item: 'ITEM-BAD' })).toBe(true)
    expect(session.snapshot.offlineQueue).toHaveLength(2)

    // Sync drains ITEM-OK, then pauses on ITEM-BAD conflict (never swallows JDE error!).
    const firstSync = await session.syncOfflineQueue()
    expect(firstSync.synced).toBe(1)
    expect(firstSync.conflicts).toBe(1)
    expect(deliveredItems).toEqual(['ITEM-OK'])
    const conflictEntry = session.snapshot.offlineQueue[0]
    expect(conflictEntry?.status).toBe('rejected')
    expect(conflictEntry?.lastError).toContain('Lot on QA hold')

    // Operator resolves hold in JDE, explicitly retries conflicted entry, and sync succeeds!
    failSecond = false
    await session.retryOfflineEntry(conflictEntry!.id)
    const secondSync = await session.syncOfflineQueue()
    expect(secondSync.synced).toBe(1)
    expect(secondSync.conflicts).toBe(0)
    expect(session.snapshot.offlineQueue).toHaveLength(0)
    expect(deliveredItems).toEqual(['ITEM-OK', 'ITEM-BAD'])
  })

  it('supports iOS target in resolveStackTargets and enforces mobile shell-action lint rules', () => {
    expect(resolveStackTargets(WAREHOUSE_PHASE11_SPEC)).toEqual(['e1', 'android', 'ios'])

    const iosOnlyWithE1App: StackSpec = {
      ...WAREHOUSE_PHASE11_SPEC,
      meta: { id: 'ios-exec', title: 'iOS Exec', targets: ['ios'] },
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'actions',
              id: 'a1',
              buttons: [
                {
                  id: 'b1',
                  label: 'Open E1',
                  actions: [{ type: 'openE1App', appId: 'P4210', formId: 'W4210E' }],
                },
              ],
            },
          ],
        },
      ],
    }
    const findings = lintStackSpec(iosOnlyWithE1App)
    expect(
      findings.some((f) => f.severity === 'error' && f.code === 'ANDROID_UNSUPPORTED_E1_ACTION'),
    ).toBe(true)
  })
})
