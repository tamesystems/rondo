import { describe, expect, it, vi } from 'vite-plus/test'

import { parseScaleWeightValue } from '@tamesystems/floor-io/scale'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import {
  fetchUdcOptions,
  formatJdeDate,
  parseCafeOneMessagePayload,
  parseJdeDateIso,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'

import {
  buildDataServicePayload,
  createStudioJdeMetadataFacade,
  formatCellValue,
  isTruncatedJdeReply,
  JDE_DATA_DICTIONARY,
  resolveExportCell,
  sortTableRows,
  StackSession,
  type JdeLocalePreferences,
  type StackSpec,
} from './core.ts'
import { validateSingleField } from './session-helpers.ts'

const DMY_PREFS: JdeLocalePreferences = {
  locale: 'en-GB',
  dateFormat: 'DMY',
  decimalSeparator: '.',
  thousandsSeparator: ',',
}

const MDY_PREFS: JdeLocalePreferences = {
  locale: 'en-US',
  dateFormat: 'MDY',
  decimalSeparator: '.',
  thousandsSeparator: ',',
}

function makeEnv() {
  return {
    effectMode: 'live' as const,
    ownerId: 'gc5-test-owner',
    now: () => 1_700_000_000_000,
    locks: () => undefined,
    storage: () => undefined,
    setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof globalThis.setTimeout>) => globalThis.clearTimeout(id),
  }
}

describe('Wave GC-5: Honest JDE Data (M4) & Classic Pages Closure (L3)', () => {
  it('GC-5.1: fixes MM/DD/YY round-trip, DMY formatDateCell, date validation, leading-zero lexical sort, missing currency, blank UDC filter, CDEC=0, DD metadata, and strict scale parsing', async () => {
    const d = new Date(2026, 3, 11)
    expect(parseJdeDateIso(formatJdeDate(d, 'MM/DD/YY'), 'MDY')).toBe('2026-04-11')

    expect(formatCellValue('11/04/2026', 'date', { localePrefs: DMY_PREFS })).toBe('11/04/2026')
    expect(formatCellValue('04/11/2026', 'date', { localePrefs: MDY_PREFS })).toBe('04/11/2026')

    const dateErr = validateSingleField(
      { id: 'd1', kind: 'date', label: 'Order Date', stateKey: 'orderDate' },
      { state: { orderDate: '2026-02-30' }, user: { userId: 'OP1' } },
    )
    expect(dateErr).toBe('Enter a valid date.')

    const sorted = sortTableRows(
      [{ mcu: '00100' }, { mcu: '00030' }, { mcu: '010' }],
      { key: 'mcu', dir: 'asc' },
      [{ key: 'mcu', label: 'Branch', format: 'text' }],
    )
    expect(sorted.map((r) => r['mcu'])).toEqual(['00030', '00100', '010'])

    const cell = resolveExportCell(
      { key: 'amt', label: 'Amount', format: 'currency', currencyKey: 'CRCD' },
      { amt: 1250, CRCD: '' },
    )
    expect(cell.formattedText).toBe('1,250')
    expect(cell.formattedText).not.toContain('$')

    const dsPayload = buildDataServicePayload(
      {
        targetName: 'F4108',
        targetType: 'table',
        queryConditions: [{ field: 'LOTS', operator: 'EQUAL', valueInput: 'lotStatus' }],
      },
      { lotStatus: ' ' },
    )
    const query = dsPayload['query'] as { condition?: { value: { content: string }[] }[] }
    expect(query?.condition?.[0]?.value?.[0]?.content).toBe(' ')

    expect(
      JDE_DATA_DICTIONARY.find((e) => e.alias === 'DOCO')?.preserveLeadingZeros,
    ).toBeUndefined()
    expect(JDE_DATA_DICTIONARY.find((e) => e.alias === 'AN8')?.preserveLeadingZeros).toBeUndefined()
    expect(JDE_DATA_DICTIONARY.find((e) => e.alias === 'UORG')?.decimals).toBe(4)

    const e1: EnterpriseOne = {
      user: { userId: 'BA_USER', environment: 'JDV920', role: '*ALL' },
      client: {
        invoke: async () => ({}),
        callAISService: async () => ({
          fs_DATABROWSE_F9210: {
            data: {
              gridData: {
                rowset: [
                  { F9210_ALIAS: 'UORG', F9210_DTAT: '9', F9210_DTAS: '15', F9210_CDEC: '0' },
                ],
              },
            },
          },
        }),
      },
    }
    const facade = createStudioJdeMetadataFacade({ enterpriseOne: e1 })
    const ddRes = await facade.lookupDataDictionaryAlias('UORG')
    expect(ddRes.status).toBe('ok')
    if (ddRes.status === 'ok') {
      expect(ddRes.data.decimals).toBe(0)
    }

    expect(parseScaleWeightValue('250 gm', { strict: true })).toBeUndefined()
    expect(parseScaleWeightValue({ grossWeight: 50, unit: 'LB' }, { strict: true })).toBeUndefined()
    expect(
      parseScaleWeightValue(
        { grossWeight: 50, tareWeight: 5, netWeight: 45, unit: 'LB', stable: true },
        { strict: true },
      )?.netWeight,
    ).toBe(45)
  })

  it('GC-5.2: detects summary.records truncation, fails closed on truncated UDC, and prevents failed queries from overwriting state', async () => {
    expect(
      isTruncatedJdeReply({
        fs_DATABROWSE_F4201: {
          data: { gridData: { summary: { records: 50 }, rowset: [{ DOCO: '1' }] } },
        },
      }),
    ).toBe(true)

    await expect(
      fetchUdcOptions(
        {
          invoke: async () => ({}),
          callAISService: async () => ({
            fs_DATABROWSE_F0005: {
              data: {
                gridData: {
                  moreRecords: true,
                  rowset: [{ F0005_KY: 'A', F0005_DL01: 'Active' }],
                },
              },
            },
          }),
        },
        '41',
        'L',
        1,
      ),
    ).rejects.toThrow(/truncated/i)

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'gc5-fail-query', title: 'GC5 Query Test', targets: ['e1'] },
      initialCard: 'main',
      initialState: { rows: [{ DOCO: '1001' }] },
      orchestrations: {
        loadRows: { name: 'ORCH_LOAD', label: 'Load Rows', mode: 'query', inputFormat: 'inputs' },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920', role: '*ALL' },
      client: {
        invoke: vi.fn(async () => ({ jde__status: 'ERROR', message: 'Database unavailable' })),
      },
    }
    const session = new StackSession(() => undefined, makeEnv())
    session.sync(spec, e1)
    await session.runActions([
      { type: 'callOrchestration', binding: 'loadRows', inputs: {}, targetStateKey: 'rows' },
    ])
    expect(session.snapshot.state['rows']).toEqual([{ DOCO: '1001' }])
    expect(session.snapshot.notice?.status).toBe('failure')
  })

  it('GC-5.3: parses expanded CafeOne interconnect payload shapes and surfaces actionable Classic Page attachment fallback', async () => {
    expect(
      parseCafeOneMessagePayload(
        JSON.stringify({ formInterconnectValues: { '1': '240118', '2': 'SO' } }),
      ),
    ).toEqual({ '1': '240118', '2': 'SO' })
    expect(parseCafeOneMessagePayload({ interconnect: { MCU: '00030' } })).toEqual({ MCU: '00030' })

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'gc5-mo', title: 'GC5 MO', targets: ['e1'] },
      initialCard: 'main',
      initialState: {},
      orchestrations: {},
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920', role: '*ALL' },
      client: {
        invoke: async () => ({}),
        callAISService: async () => {
          throw new JdeConfigurationError('Page services only support JSON requests and replies.')
        },
      },
    }
    const session = new StackSession(() => undefined, makeEnv())
    session.sync(spec, e1)
    await session.downloadNativeAttachmentFile('atts', 'ABGT', ['4242'], 1, 'spec.pdf')
    const preview = session.snapshot.state['__mo_preview_atts'] as { previewError?: string }
    expect(preview?.previewError).toContain('Classic Page JSON proxy')
  })
})
