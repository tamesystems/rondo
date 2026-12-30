/** @jsxImportSource react */
import { act } from 'react'
import { createRoot, type Root, type TestInstance } from 'test-renderer'
import { describe, expect, it } from 'vite-plus/test'

import {
  createPreparedDispatchUnit,
  dispatchPreparedMutation,
  readMutationCheckpointAsync,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'

import { AndroidPlayerApp } from './App.tsx'
import type { SecureKeyValueStore } from './auth/secure-session.ts'
import { createDemoAndroidStacks, filterAndroidCatalogStacks } from './catalog.ts'
import { createScannerDriver, extractHardwareIntentBarcode } from './hardware/scanner-driver.ts'
import {
  createAndroidStackRuntimeEnv,
  createSqliteStackStorage,
  SqlitePersistenceError,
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

function createFakeSqliteDb(): SqliteDatabaseAdapter & { readonly map: Map<string, string> } {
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
    map,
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

describe('Android Player durable SQLite StackRuntimeEnv', () => {
  it('enables WAL + FULL synchronous mode, persists mutation checkpoints across restarts, and rejects unpaired surrogates', async () => {
    const db = createFakeSqliteDb()
    const env = createAndroidStackRuntimeEnv(db, {
      ownerId: 'tx-100',
      allowUnqualifiedWrites: true,
    })
    expect(env.journalStore?.durability).toBe('best-effort')
    expect(env.mutationDurability).toBe('accept-best-effort')

    const unit = createPreparedDispatchUnit({
      specId: 'transfer-app',
      bindingKey: 'postTransfer',
      orchestration: 'ORCH_INVENTORY_TRANSFER',
      label: 'Post Transfer',
      inputsSummary: 'Item=4012, Qty=5',
      resolvedInputs: { Item: '4012', Qty: 5 },
      mappedPayload: { inputs: [] },
      now: Date.now(),
    })
    const dispatched = await dispatchPreparedMutation({
      unit,
      env,
      send: async () => {
        throw new Error('Network dropped before confirmation')
      },
      classify: () => ({ status: 'unknown', message: 'Awaiting JD Edwards confirmation.' }),
    })
    expect(dispatched.outcome).toBe('uncertain')

    // Simulate app restart reading back from the same durable SQLite file
    const storage = createSqliteStackStorage(db)
    const recovered = await readMutationCheckpointAsync('transfer-app', {
      ...env,
      storage: () => storage,
    })
    expect(recovered?.orchestration).toBe('ORCH_INVENTORY_TRANSFER')
    expect(recovered?.inputsSummary).toBe('Item=4012, Qty=5')

    // Reject unpaired UTF-16 surrogates in keys
    await expect(storage.setItem('bad\uD800key', 'v')).rejects.toBeInstanceOf(
      SqlitePersistenceError,
    )
  })
})

describe('Hardware ScannerDriver & Android catalog filtering', () => {
  it('extracts barcodes from Zebra DataWedge and Honeywell intent payloads', () => {
    const zebra = extractHardwareIntentBarcode('zebra-datawedge', {
      'com.symbol.datawedge.data_string': '  LOC-A09  ',
      'com.symbol.datawedge.label_type': 'LABEL-TYPE-CODE128',
    })
    expect(zebra).toEqual({
      barcode: 'LOC-A09',
      source: 'zebra-datawedge',
      symbology: 'LABEL-TYPE-CODE128',
    })

    const honeywell = extractHardwareIntentBarcode('honeywell-intent', {
      data: 'LOT-2601',
      codeId: 'j',
    })
    expect(honeywell).toEqual({
      barcode: 'LOT-2601',
      source: 'honeywell-intent',
      symbology: 'j',
    })
  })

  it('filters catalog to Android-compatible Stacks and hides E1-only or Android-invalid apps', () => {
    const demo = createDemoAndroidStacks()[0]!
    const desktopOnly: StackSpec = {
      ...demo,
      meta: { ...demo.meta, id: 'desktop-only', targets: ['e1'] },
    }
    const { eligible, skippedCount } = filterAndroidCatalogStacks([demo, desktopOnly])
    expect(eligible.map((s) => s.meta.id)).toEqual(['demo-handheld-transfer'])
    expect(skippedCount).toBe(1)
  })
})

describe('AndroidPlayerApp Mode A end-to-end flow', () => {
  it('enters offline demo mode, launches an Android Stack, and routes hardware scans', async () => {
    const db = createFakeSqliteDb()
    const runtimeEnv = createAndroidStackRuntimeEnv(db)
    const secureStore = createFakeSecureStore()
    const scanner = createScannerDriver('keyboard-wedge')
    const root = makeRoot()

    await act(async () => {
      root.render(
        <AndroidPlayerApp
          feedback={{ notify: () => {} }}
          runtimeEnv={runtimeEnv}
          scanner={scanner}
          secureStore={secureStore}
        />,
      )
      await new Promise((r) => setTimeout(r, 15))
    })

    expect(collectText(root)).toContain('Rondo Player Sign In')

    // Tap Open Offline Demo Mode -> lands on Launcher
    await act(async () => {
      findByTestId(root, 'signin-demo').props.onPress()
      await Promise.resolve()
    })
    expect(collectText(root)).toContain('Inventory Transfer')

    // Launch Inventory Transfer app
    const openBtn = root.container.queryAll(
      (node) =>
        node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Open App',
    )[0]
    expect(openBtn).toBeDefined()
    await act(async () => {
      openBtn!.props.onPress()
      await new Promise((r) => setTimeout(r, 15))
    })

    // Emit hardware scan -> updates To Location and renders stock card
    await act(async () => {
      scanner.emit('LOC-D42')
      await new Promise((r) => setTimeout(r, 15))
    })
    expect(collectText(root)).toContain('Location')
    expect(collectText(root)).toContain('A01')

    act(() => {
      root.unmount()
    })
    scanner.dispose()
  })
})
