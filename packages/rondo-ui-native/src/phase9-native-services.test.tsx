/** @jsxImportSource react */
import { act } from 'react'
import { createRoot, type Root, type TestInstance } from 'test-renderer'
import { describe, expect, it } from 'vite-plus/test'

import {
  DATA_SERVICE,
  DATA_SERVICE_NEXT,
  MEDIA_OBJECT_ADDTEXT_SERVICE,
  MEDIA_OBJECT_LIST_SERVICE,
  MEDIA_OBJECT_TEXT_SERVICE,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import type { StackRuntimeEnv, StackSpec, StackStorage } from '@tamesystems/rondo-stacks/core'

import { NativeStackRenderer } from './NativeStackRenderer.tsx'
import { NativeThemeProvider } from './theme.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function queryByTestId(root: Root, testID: string): TestInstance | undefined {
  return root.container.queryAll((node) => node.props.testID === testID)[0]
}

function collectText(root: Root): string {
  const out: string[] = []
  const visit = (node: unknown): void => {
    if (typeof node === 'string' || typeof node === 'number') {
      out.push(String(node))
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item)
      }
      return
    }
    if (node !== null && typeof node === 'object' && 'children' in node) {
      visit((node as { children?: unknown }).children)
    }
  }
  visit(root.container.toJSON())
  return out.join(' ')
}

function createMemoryEnv(): StackRuntimeEnv {
  const map = new Map<string, string>()
  const storage: StackStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v)
    },
    removeItem: (k) => {
      map.delete(k)
    },
  }
  return {
    effectMode: 'live',
    ownerId: 'native-phase9',
    now: () => 1_700_000_000_000,
    locks: () => undefined,
    storage: () => storage,
    mutationDurability: 'accept-best-effort',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (h) => globalThis.clearTimeout(h),
  }
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

const ZERO_ORCH_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'zero-orch-handheld', title: 'Zero-Orch Warehouse Inquiry', targets: ['android'] },
  initialCard: 'browse',
  initialState: { itemCode: '210', statusCode: '', stockRows: [] },
  orchestrations: {
    browseStock: {
      name: 'F41021_BROWSE',
      label: 'Browse F41021 Stock',
      mode: 'query',
      inputFormat: 'inputs',
      resultPath: 'fs_DATABROWSE_F41021.data.gridData.rowset',
      dataService: {
        targetName: 'F41021',
        targetType: 'table',
        maxPageSize: 1,
      },
    },
  },
  cards: [
    {
      id: 'browse',
      title: 'Browse',
      onEnter: [
        {
          type: 'callOrchestration',
          binding: 'browseStock',
          inputs: {},
          targetStateKey: 'stockRows',
        },
      ],
      blocks: [
        {
          kind: 'form',
          id: 'filters',
          fields: [
            {
              id: 'f-status',
              kind: 'select',
              label: 'Lot Status (UDC 41/L)',
              stateKey: 'statusCode',
              udc: { sy: '41', rt: 'L' },
            },
          ],
          actions: [],
        },
        {
          kind: 'table',
          id: 'stock-tbl',
          title: 'On-Hand Balances',
          rowsPath: 'stockRows',
          mobileCardTemplate: { titleKey: 'F41021_LOCN', metricKey: 'F41021_PQOH' },
          columns: [
            { key: 'F41021_LOCN', label: 'Location' },
            { key: 'F41021_PQOH', label: 'Qty', format: 'number' },
          ],
        },
        {
          kind: 'attachments',
          id: 'mo-notes',
          title: 'Item Media Objects',
          binding: 'browseStock',
          inputs: {},
          mediaObject: {
            structure: 'GT4101',
            keyInputs: [{ $state: 'itemCode' }],
          },
        },
      ],
    },
  ],
}

describe('Phase 9 zero-orchestration JDE DataBrowse, UDC, and F00165 on Android', () => {
  it('hydrates F0005 UDCs, paginates /dataservice/next.ais, and loads/adds F00165 Media Object notes', async () => {
    let savedNote = 'Initial warehouse note'
    const e1: EnterpriseOne = {
      user: { userId: 'WH_OP', environment: 'JPD920' },
      client: {
        invoke: async () => ({}),
        callAISService: async (service, payload) => {
          if (service === DATA_SERVICE) {
            const rec = payload as { targetName?: string }
            if (rec.targetName === 'F0005') {
              return {
                fs_DATABROWSE_F0005: {
                  data: {
                    gridData: {
                      rowset: [
                        { F0005_KY: 'H', F0005_DL01: 'Hold' },
                        { F0005_KY: 'A', F0005_DL01: 'Available' },
                      ],
                    },
                  },
                },
              }
            }
            return {
              fs_DATABROWSE_F41021: {
                data: { gridData: { rowset: [{ F41021_LOCN: 'A-01', F41021_PQOH: 10 }] } },
              },
              links: [{ rel: 'next', href: '/jderest/v2/dataservice/next?id=page2' }],
            }
          }
          if (service === DATA_SERVICE_NEXT) {
            return {
              fs_DATABROWSE_F41021: {
                data: { gridData: { rowset: [{ F41021_LOCN: 'B-02', F41021_PQOH: 25 }] } },
              },
            }
          }
          if (service === MEDIA_OBJECT_TEXT_SERVICE) {
            return { text: savedNote }
          }
          if (service === MEDIA_OBJECT_LIST_SERVICE) {
            return { mediaObjects: [{ sequence: 1, itemName: 'PackingSlip.pdf', moType: 'FILE' }] }
          }
          if (service === MEDIA_OBJECT_ADDTEXT_SERVICE) {
            const rec = payload as { inputText?: string }
            savedNote = `${savedNote}\n${rec.inputText ?? ''}`.trim()
            return { addTextStatus: 'Success', sequence: 1 }
          }
          return {}
        },
      },
    }

    const root = createRoot({ textComponentTypes: ['Text'] })
    act(() => {
      root.render(
        <NativeThemeProvider>
          <NativeStackRenderer
            enterpriseOne={e1}
            runtimeEnv={createMemoryEnv()}
            spec={ZERO_ORCH_SPEC}
          />
        </NativeThemeProvider>,
      )
    })
    await flush()

    // Page 1 loaded + UDC options hydrated + Load More button visible.
    expect(collectText(root)).toContain('A-01')
    expect(queryByTestId(root, 'btn-load-more-stock-tbl')).toBeDefined()

    // Tap "Load More Records" -> fetches /dataservice/next.ais and appends B-02.
    act(() => {
      ;(queryByTestId(root, 'btn-load-more-stock-tbl')!.props.onPress as () => void)()
    })
    await flush()
    expect(collectText(root)).toContain('B-02')
    expect(queryByTestId(root, 'btn-load-more-stock-tbl')).toBeUndefined()

    // Tap "Refresh JDE Attachments" -> reads F00165 note and file list.
    act(() => {
      ;(queryByTestId(root, 'btn-load-attachments-mo-notes')!.props.onPress as () => void)()
    })
    await flush()
    expect(collectText(root)).toContain('Initial warehouse note')
    expect(collectText(root)).toContain('PackingSlip.pdf')

    // Add a new plain-text note directly to F00165 without an orchestration!
    act(() => {
      ;(queryByTestId(root, 'field-note-mo-notes')!.props.onChangeText as (v: string) => void)(
        'Damaged pallet corner verified',
      )
    })
    act(() => {
      ;(queryByTestId(root, 'btn-add-note-mo-notes')!.props.onPress as () => void)()
    })
    await flush()
    expect(collectText(root)).toContain('Damaged pallet corner verified')

    act(() => {
      root.unmount()
    })
  })
})
