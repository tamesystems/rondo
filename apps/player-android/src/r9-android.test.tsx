/** @jsxImportSource react */
import { act } from 'react'
import { createRoot, type Root, type TestInstance } from 'test-renderer'
import { describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import {
  createPreparedDispatchUnit,
  dispatchPreparedMutation,
  type StackRuntimeEnv,
  type StackSpec,
  type StackStorage,
} from '@tamesystems/rondo-stacks/core'

import {
  buildAndroidAppRestrictionsXml,
  buildLabelPrinterModuleKt,
} from '../plugins/withE1HardwareAndMdm.ts'
import { AndroidPlayerApp } from './App.tsx'
import type { SecureKeyValueStore } from './auth/secure-session.ts'
import { parseAndroidManagedConfig } from './config/mdm-config.ts'
import {
  createAndroidLabelPrinterDriver,
  saveLabelPrinterSettings,
  type NativeLabelPrinterModule,
} from './hardware/printer-driver.ts'
import {
  createAndroidStackRuntimeEnv,
  type SqliteDatabaseAdapter,
} from './storage/sqlite-runtime-env.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeRoot(): Root {
  return createRoot({ textComponentTypes: ['Text'] })
}

function findByTestId(root: Root, testID: string): TestInstance {
  const found = root.container.queryAll((node) => node.props.testID === testID)[0]
  if (found === undefined) {
    throw new Error(`testID "${testID}" not found`)
  }
  return found
}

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

async function waitForUi(ms = 25): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

function createFakeSqliteDb(): SqliteDatabaseAdapter {
  const map = new Map<string, string>()
  const journalMap = new Map<
    string,
    { record_json: string; updated_at_ms: number; write_seq: number }
  >()
  let lastWriteSeq = 0
  let userVersion = 0
  let journalMode = 'delete'
  let synchronous = 1
  return {
    async execAsync(sql) {
      if (sql.includes('journal_mode = WAL')) {
        journalMode = 'wal'
      }
      if (sql.includes('synchronous = FULL')) {
        synchronous = 2
      }
      if (sql.includes('user_version = 1')) {
        userVersion = 1
      }
    },
    async getAllAsync(sql, ...params) {
      if (sql === 'PRAGMA user_version') {
        return [{ user_version: userVersion }]
      }
      if (sql === 'PRAGMA journal_mode') {
        return [{ journal_mode: journalMode }]
      }
      if (sql === 'PRAGMA synchronous') {
        return [{ synchronous }]
      }
      if (sql.includes('pragma_table_info')) {
        return [{ n: 1 }]
      }
      if (sql.includes('RETURNING last_seq')) {
        lastWriteSeq += 1
        return [{ last_seq: lastWriteSeq }]
      }
      const key = String(params[0] ?? '')
      if (sql.includes('record_json')) {
        const record = journalMap.get(key)
        return record === undefined
          ? []
          : [
              {
                record_json: record.record_json,
                updated_at_ms: record.updated_at_ms,
                write_seq: record.write_seq,
              },
            ]
      }
      const val = map.get(key)
      return val === undefined ? [] : [{ value: val }]
    },
    async runAsync(sql, ...params) {
      if (sql.includes('durable_effects_journal')) {
        if (sql.startsWith('INSERT')) {
          journalMap.set(String(params[0]), {
            record_json: String(params[1]),
            updated_at_ms: Number(params[2] ?? 0),
            write_seq: Number(params[3] ?? 0),
          })
        } else if (sql.startsWith('UPDATE')) {
          journalMap.set(String(params[3]), {
            record_json: String(params[0]),
            updated_at_ms: Number(params[1] ?? 0),
            write_seq: Number(params[2] ?? 0),
          })
        } else if (sql.startsWith('DELETE')) {
          journalMap.delete(String(params[0]))
        }
        return
      }
      if (sql.startsWith('INSERT INTO e1_stack_entries')) {
        map.set(String(params[0]), String(params[1]))
      } else if (sql.startsWith('DELETE FROM e1_stack_entries')) {
        map.delete(String(params[0]))
      }
    },
    async withTransactionAsync(run) {
      await run()
    },
  }
}

function createFakeSecureStore(): SecureKeyValueStore {
  const map = new Map<string, string>()
  return {
    async getItemAsync(key) {
      return map.get(key) ?? null
    },
    async setItemAsync(key, value) {
      map.set(key, value)
    },
    async deleteItemAsync(key) {
      map.delete(key)
    },
  }
}

function createMemoryRuntimeEnv(): StackRuntimeEnv {
  const map = new Map<string, string>()
  const storage: StackStorage = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
  }
  return {
    effectMode: 'live',
    ownerId: 'r9-android-test',
    now: () => Date.now(),
    locks: () => undefined,
    storage: () => storage,
    mutationDurability: 'accept-best-effort',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
}

function buildWriteSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r9-write', title: 'Write Test', targets: ['android'] },
    initialCard: 'main',
    initialState: { item: 'A1' },
    orchestrations: {
      postItem: {
        name: 'ORCH_POST_ITEM',
        label: 'Post Item',
        mode: 'mutation',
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
            id: 'act',
            buttons: [
              {
                id: 'post',
                label: 'Post Item',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'postItem',
                    inputs: { Item: { $state: 'item' } },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildPrintSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r9-print-ui', title: 'Print Labels', targets: ['android'] },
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
}

async function openStack(root: Root, stackId: string): Promise<void> {
  const row = findByTestId(root, `launcher-app-${stackId}`)
  const openButton = row.queryAll((node) => typeof node.props.onPress === 'function')[0]
  if (openButton === undefined) {
    throw new Error(`Open button for "${stackId}" not found`)
  }
  await act(async () => {
    openButton.props.onPress()
    await new Promise((resolve) => setTimeout(resolve, 15))
  })
}

describe('R9 item 6 — Android demos run offline only', () => {
  it('never offers or runs demo stacks on a live connection when the JDE catalog is empty or fails', async () => {
    for (const mode of ['empty', 'failed'] as const) {
      const { client } = createFakeOrchestrationClient(() => {
        if (mode === 'failed') {
          throw new Error('AIS catalog unavailable')
        }
        return {}
      })
      const e1: EnterpriseOne = {
        user: { userId: 'LIVE_OP', environment: 'JPD920' },
        client,
      }
      const root = makeRoot()
      await act(async () => {
        root.render(
          <AndroidPlayerApp
            feedback={{ notify: () => {} }}
            initialEnterpriseOne={e1}
            runtimeEnv={createMemoryRuntimeEnv()}
            secureStore={createFakeSecureStore()}
          />,
        )
      })
      await waitForUi(30)

      expect(collectText(root)).not.toContain('Inventory Transfer')
      expect(collectText(root)).not.toContain('demo-handheld-transfer')
      const demoRows = root.container.queryAll((node) =>
        String(node.props.testID ?? '').startsWith('launcher-app-demo-'),
      )
      expect(demoRows).toHaveLength(0)

      act(() => {
        root.unmount()
      })
    }
  })

  it('labels explicit offline demo mode clearly and keeps demo stacks available there', async () => {
    const root = makeRoot()
    await act(async () => {
      root.render(
        <AndroidPlayerApp
          feedback={{ notify: () => {} }}
          runtimeEnv={createMemoryRuntimeEnv()}
          secureStore={createFakeSecureStore()}
        />,
      )
      await new Promise((resolve) => setTimeout(resolve, 15))
    })
    await act(async () => {
      findByTestId(root, 'signin-demo').props.onPress()
      await new Promise((resolve) => setTimeout(resolve, 15))
    })
    expect(collectText(root)).toContain('Inventory Transfer')
    expect(collectText(root)).toContain('Offline Demo Mode')
    expect(queryByTestId(root, 'demo-mode-notice')).toBeDefined()
    act(() => {
      root.unmount()
    })
  })
})

describe('R9 item 22 — Android read-only by default and visibly unqualified writes', () => {
  it('defaults the Android journal to read-only and refuses writes with an operator explanation', async () => {
    const env = createAndroidStackRuntimeEnv(createFakeSqliteDb(), { ownerId: 'ro-device' })
    expect(env.mutationDurability).toBe('strict')

    const unit = createPreparedDispatchUnit({
      specId: 'r9-write',
      bindingKey: 'postItem',
      orchestration: 'ORCH_POST_ITEM',
      label: 'Post Item',
      inputsSummary: 'Item=A1',
      resolvedInputs: { Item: 'A1' },
      mappedPayload: { inputs: [] },
      now: Date.now(),
    })
    const send = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const refused = await dispatchPreparedMutation({
      unit,
      env,
      send,
      classify: () => ({ status: 'success', message: 'ok' }),
    })
    expect(refused.outcome).toBe('blocked')
    expect(send).not.toHaveBeenCalled()
    if (refused.outcome === 'blocked') {
      expect(refused.message).toMatch(/not qualified/i)
      expect(refused.message).toMatch(/administrator/i)
    }

    const adminEnv = createAndroidStackRuntimeEnv(createFakeSqliteDb(), {
      ownerId: 'rw-device',
      allowUnqualifiedWrites: true,
    })
    expect(adminEnv.mutationDurability).toBe('accept-best-effort')
    const sendAdmin = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const allowed = await dispatchPreparedMutation({
      unit,
      env: adminEnv,
      send: sendAdmin,
      classify: () => ({ status: 'success', message: 'ok' }),
    })
    expect(allowed.outcome).toBe('confirmed')
    expect(sendAdmin).toHaveBeenCalledTimes(1)
  })

  it('refuses a live write in the Android UI by default without calling JDE', async () => {
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const e1: EnterpriseOne = {
      user: { userId: 'LIVE_OP', environment: 'JPD920' },
      client: { invoke },
    }
    const root = makeRoot()
    await act(async () => {
      root.render(
        <AndroidPlayerApp
          initialEnterpriseOne={e1}
          initialStacks={[buildWriteSpec()]}
          runtimeEnv={createAndroidStackRuntimeEnv(createFakeSqliteDb(), { ownerId: 'ro-ui' })}
          secureStore={createFakeSecureStore()}
        />,
      )
    })
    await waitForUi()
    await openStack(root, 'r9-write')
    await act(async () => {
      findByTestId(root, 'btn-post').props.onPress()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(invoke).not.toHaveBeenCalled()
    expect(collectText(root)).toMatch(/not qualified/i)
    expect(collectText(root)).toMatch(/administrator/i)
    act(() => {
      root.unmount()
    })
  })

  it('reads the administrator opt-in from MDM config and shows an unqualified-writes notice', async () => {
    const defaults = parseAndroidManagedConfig({})
    expect(defaults.allowUnqualifiedWrites).toBe(false)
    const optedIn = parseAndroidManagedConfig({ allowUnqualifiedWrites: true })
    expect(optedIn.allowUnqualifiedWrites).toBe(true)
    const xml = buildAndroidAppRestrictionsXml()
    expect(xml).toContain('android:key="allowUnqualifiedWrites"')
    expect(xml).toContain('android:defaultValue="false"')

    const e1: EnterpriseOne = {
      user: { userId: 'LIVE_OP', environment: 'JPD920' },
      client: createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' })).client,
    }
    const root = makeRoot()
    await act(async () => {
      root.render(
        <AndroidPlayerApp
          initialEnterpriseOne={e1}
          initialStacks={[buildWriteSpec()]}
          managedConfig={{ allowUnqualifiedWrites: true }}
          runtimeEnv={createAndroidStackRuntimeEnv(createFakeSqliteDb(), {
            ownerId: 'rw-ui',
            allowUnqualifiedWrites: true,
          })}
          secureStore={createFakeSecureStore()}
        />,
      )
    })
    await waitForUi()
    expect(queryByTestId(root, 'unqualified-writes-notice')).toBeDefined()
    expect(collectText(root)).toContain('Unqualified writes')
    await openStack(root, 'r9-write')
    expect(queryByTestId(root, 'unqualified-writes-notice')).toBeDefined()
    act(() => {
      root.unmount()
    })
  })
})

describe('R9 item 24 — Android label print truthfulness', () => {
  it('treats a socket flush handoff as unconfirmed and marks the native bridge accordingly', async () => {
    const nativePrinter: NativeLabelPrinterModule = {
      sendZplTcp: vi.fn().mockResolvedValue({ sent: true, acknowledged: false }),
      sendZplBluetooth: vi.fn().mockResolvedValue({ sent: true, acknowledged: false }),
      listPairedBluetoothPrinters: vi.fn().mockResolvedValue([]),
    }
    const driver = createAndroidLabelPrinterDriver(
      () => ({ transport: 'tcp', host: '192.168.10.55', port: 9100 }),
      { nativeModule: nativePrinter },
    )
    const receipt = await driver.printZpl({
      label: 'Pallet Tag',
      zpl: '^XA^FDTEST^FS^XZ',
      copies: 1,
    })
    expect(receipt).toEqual(expect.objectContaining({ acknowledged: false }))

    const kt = buildLabelPrinterModuleKt('org.e1pages.player')
    expect(kt).toContain('acknowledged')
    expect(kt).toContain('putBoolean("sent", true)')
  })

  async function printWithNativeResult(result: {
    readonly sent: boolean
    readonly acknowledged: boolean
  }): Promise<string> {
    const secureStore = createFakeSecureStore()
    await saveLabelPrinterSettings(
      { transport: 'tcp', host: '192.168.10.55', port: 9100 },
      secureStore,
    )
    const sendZplTcp = vi.fn().mockResolvedValue(result)
    const nativePrinter: NativeLabelPrinterModule = {
      sendZplTcp,
      sendZplBluetooth: vi.fn().mockResolvedValue(result),
      listPairedBluetoothPrinters: vi.fn().mockResolvedValue([]),
    }
    const e1: EnterpriseOne = {
      user: { userId: 'LIVE_OP', environment: 'JPD920' },
      client: createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' })).client,
    }
    const root = makeRoot()
    await act(async () => {
      root.render(
        <AndroidPlayerApp
          initialEnterpriseOne={e1}
          initialStacks={[buildPrintSpec()]}
          nativePrinterModule={nativePrinter}
          runtimeEnv={createMemoryRuntimeEnv()}
          secureStore={secureStore}
        />,
      )
    })
    await waitForUi()
    await openStack(root, 'r9-print-ui')
    await act(async () => {
      findByTestId(root, 'btn-print').props.onPress()
      await new Promise((resolve) => setTimeout(resolve, 25))
    })
    expect(sendZplTcp).toHaveBeenCalledTimes(1)
    const screenText = collectText(root)
    act(() => {
      root.unmount()
    })
    return screenText
  }

  it('does not display Printed in the Android UI for a transport-only print', async () => {
    const screenText = await printWithNativeResult({ sent: true, acknowledged: false })
    expect(screenText).toContain('Sent to printer (not confirmed)')
    expect(screenText).not.toContain('Printed "Pallet Tag"')
  })

  it('displays Printed only when the native bridge reports a printer acknowledgement', async () => {
    const screenText = await printWithNativeResult({ sent: true, acknowledged: true })
    expect(screenText).toContain('Printed "Pallet Tag"')
    expect(screenText).not.toContain('Sent to printer (not confirmed)')
  })

  it('shows a print failure when the native bridge reports the job was not sent', async () => {
    const screenText = await printWithNativeResult({ sent: false, acknowledged: false })
    expect(screenText).not.toContain('Printed "Pallet Tag"')
    expect(screenText).toContain('Could not print "Pallet Tag"')
    expect(screenText).toMatch(/not sent/i)
  })
})
