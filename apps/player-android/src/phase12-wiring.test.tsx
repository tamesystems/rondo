/** @jsxImportSource react */
import { act } from 'react'
import { Platform, Pressable, View } from 'react-native'
import { createRoot, type Root, type TestInstance } from 'test-renderer'
import { describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import {
  buildOfflineExecutionEnvelope,
  enqueueOfflineMutationAsync,
  type StackRuntimeEnv,
  type StackSpec,
  type StackStorage,
} from '@tamesystems/rondo-stacks/core'
import { NativeStackRenderer, NativeThemeProvider } from '@tamesystems/rondo-ui-native'

import {
  buildHardwarePackageKt,
  buildLabelPrinterModuleKt,
} from '../plugins/withE1HardwareAndMdm.ts'
import { AndroidPlayerApp } from './App.tsx'
import { PrinterSetupModal } from './hardware/PrinterSetupModal.tsx'
import type { SecureKeyValueStore } from './auth/secure-session.ts'
import {
  createAndroidLabelPrinterDriver,
  loadLabelPrinterSettings,
  saveLabelPrinterSettings,
  validatePrinterSettings,
  type NativeLabelPrinterModule,
} from './hardware/printer-driver.ts'

vi.mock('expo-camera', () => ({
  CameraView: View,
  useCameraPermissions: () => [{ granted: true }, async () => ({ granted: true })],
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function createMemoryStorage(): StackStorage {
  const map = new Map<string, string>()
  return {
    getItem: (key) => Promise.resolve(map.get(key) ?? null),
    setItem: (key, value) => {
      map.set(key, value)
      return Promise.resolve()
    },
    removeItem: (key) => {
      map.delete(key)
      return Promise.resolve()
    },
  }
}

function createMemoryRuntimeEnv(storage: StackStorage, ownerId = 'device-1'): StackRuntimeEnv {
  return {
    effectMode: 'live',
    ownerId,
    now: () => Date.now(),
    locks: () => undefined,
    storage: () => storage,
    mutationDurability: 'accept-best-effort',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
}

function createMemorySecureStore(): SecureKeyValueStore {
  const map = new Map<string, string>()
  return {
    getItemAsync: (key) => Promise.resolve(map.get(key) ?? null),
    setItemAsync: (key, value) => {
      map.set(key, value)
      return Promise.resolve()
    },
    deleteItemAsync: (key) => {
      map.delete(key)
      return Promise.resolve()
    },
  }
}

function findByTestId(root: Root, testID: string): TestInstance {
  const matches = root.container.queryAll((node) => node.props['testID'] === testID)
  if (matches.length === 0) {
    throw new Error(`No node found with testID="${testID}"`)
  }
  return matches[0]!
}

function textOf(node: TestInstance): string {
  const parts: string[] = []
  const visit = (cur: TestInstance | string) => {
    if (typeof cur === 'string') {
      parts.push(cur)
      return
    }
    for (const child of cur.children) {
      visit(child as TestInstance | string)
    }
  }
  visit(node)
  return parts.join(' ')
}

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

function buildPhase12Spec(): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'phase12-warehouse',
      title: 'Warehouse Transfer',
      subtitle: 'Move stock',
      targets: ['android', 'ios'],
      translations: {
        S: {
          'meta.title': 'Transferencia de Almacén',
          'field.scanItem.label': 'Escanear Artículo',
          'button.printBtn.label': 'Imprimir Etiqueta',
        },
      },
    },
    initialState: {
      item: 'PART-42',
      dueDate: '2026-04-15',
      qty: 1234.5,
      rows: [{ item: 'PART-42', qty: 1234.5, dueDate: '2026-04-15' }],
    },
    initialCard: 'main',
    orchestrations: {
      transfer: {
        name: 'ORCH_INVENTORY_TRANSFER',
        label: 'Inventory Transfer',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
      },
    },
    cards: [
      {
        id: 'main',
        title: 'Scan',
        blocks: [
          {
            kind: 'form',
            id: 'scan-form',
            fields: [{ id: 'scanItem', kind: 'scan', label: 'Scan Item', stateKey: 'item' }],
            actions: [],
          },
          {
            kind: 'facts',
            id: 'facts-block',
            items: [
              { label: 'Due', value: { $state: 'dueDate' }, format: 'date' },
              { label: 'Qty', value: { $state: 'qty' }, format: 'number' },
            ],
          },
          {
            kind: 'actions',
            id: 'act-block',
            buttons: [
              {
                id: 'printBtn',
                label: 'Print Label',
                variant: 'primary',
                actions: [
                  {
                    type: 'printLabel',
                    label: 'Item Label',
                    format: 'zpl',
                    zplTemplate: '^XA^FO20,20^FD{{state.item}}^FS^XZ',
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

describe('Phase 12 — Last-mile mobile wiring (offline UI, camera scan, ZPL printer, i18n, MDM)', () => {
  it('displays Offline Outbox banner, pauses on JDE conflict, allows Discard, and auto-syncs on reconnect', async () => {
    const storage = createMemoryStorage()
    const runtimeEnv = createMemoryRuntimeEnv(storage, 'device-1')
    const spec = buildPhase12Spec()

    let callCount = 0
    const { client } = createFakeOrchestrationClient((call) => {
      callCount += 1
      const payload = call.payload as Record<string, unknown> | undefined
      if (payload?.['Item'] === 'BAD-LOT') {
        return { jde__status: 'ERROR', message: 'Invalid Lot Number' }
      }
      return { jde__status: 'SUCCESS' }
    })
    const e1: EnterpriseOne = { user: { userId: 'OP1' }, client }
    const executionEnvelope = buildOfflineExecutionEnvelope({
      spec,
      enterpriseOne: e1,
      bindingKey: 'transfer',
      binding: spec.orchestrations['transfer']!,
    })

    await enqueueOfflineMutationAsync(
      {
        id: 'off-1',
        specId: spec.meta.id,
        executionEnvelope,
        bindingKey: 'transfer',
        orchestration: 'ORCH_INVENTORY_TRANSFER',
        label: 'Transfer #1 (Bad Lot)',
        resolvedInputs: { Item: 'BAD-LOT' },
        payload: { Item: 'BAD-LOT' },
        inputsSummary: 'Item=BAD-LOT',
        createdAt: Date.now(),
      },
      runtimeEnv,
    )
    await enqueueOfflineMutationAsync(
      {
        id: 'off-2',
        specId: spec.meta.id,
        executionEnvelope,
        bindingKey: 'transfer',
        orchestration: 'ORCH_INVENTORY_TRANSFER',
        label: 'Transfer #2 (Good)',
        resolvedInputs: { Item: 'GOOD-ITEM' },
        payload: { Item: 'GOOD-ITEM' },
        inputsSummary: 'Item=GOOD-ITEM',
        createdAt: Date.now() + 1,
      },
      runtimeEnv,
    )

    const root = createRoot()
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <NativeStackRenderer
            enterpriseOne={e1}
            isOnline={false}
            runtimeEnv={runtimeEnv}
            spec={spec}
          />
        </NativeThemeProvider>,
      )
      await flushMicrotasks(12)
    })

    expect(textOf(findByTestId(root, 'native-offline-outbox'))).toContain('Offline · 2 queued')

    // Reconnect (false -> true) auto-triggers FIFO sync; first item conflicts and halts queue!
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <NativeStackRenderer
            enterpriseOne={e1}
            isOnline={true}
            runtimeEnv={runtimeEnv}
            spec={spec}
          />
        </NativeThemeProvider>,
      )
      await flushMicrotasks(14)
    })

    expect(callCount).toBe(1)
    expect(textOf(findByTestId(root, 'native-offline-outbox'))).toContain(
      '1 offline transaction conflict',
    )

    // Open Review Queue sheet and discard conflicted item off-1
    await act(async () => {
      findByTestId(root, 'offline-outbox-review').props['onPress']()
      await flushMicrotasks(4)
    })
    const sheet = findByTestId(root, 'offline-outbox-sheet')
    expect(textOf(sheet)).toContain('Transfer #1 (Bad Lot)')
    expect(textOf(sheet)).toContain('Invalid Lot Number')

    await act(async () => {
      findByTestId(root, 'offline-discard-off-1').props['onPress']()
      await flushMicrotasks(4)
    })
    // First tap arms the 2-step discard guard without dropping the entry
    expect(findByTestId(root, 'offline-discard-guard-off-1')).toBeTruthy()
    await act(async () => {
      findByTestId(root, 'offline-discard-confirm-off-1').props['onPress']()
      await flushMicrotasks(10)
    })

    // Now sync remaining good entry
    await act(async () => {
      findByTestId(root, 'offline-outbox-sync').props['onPress']()
      await flushMicrotasks(12)
    })
    expect(callCount).toBe(2)
    act(() => root.unmount())
  })

  it.each([
    ['ios', 'ZQ521A123', 'ZQ521A123'],
    ['ios', '42', '42'],
    ['ios', 'aa:bb:cc:dd:ee:ff', 'aa:bb:cc:dd:ee:ff'],
    ['ios', ' zQ521a123 ', 'zQ521a123'],
    ['android', ' aa:bb:cc:dd:ee:ff ', 'AA:BB:CC:DD:EE:FF'],
  ] as const)(
    'saves and prints to the selected %s printer %s as %s',
    async (platform, address, expected) => {
      const os = Platform.OS
      const root = createRoot()
      const onSave = vi.fn()
      try {
        Platform.OS = platform
        await act(async () => {
          root.render(
            <NativeThemeProvider>
              <PrinterSetupModal
                open
                settings={{ transport: 'bluetooth' }}
                nativeModule={{
                  listPairedBluetoothPrinters: async () => [{ name: 'ZQ521', address }],
                  sendZplBluetooth: vi.fn(),
                  sendZplTcp: vi.fn(),
                }}
                printerDriver={{ printZpl: vi.fn() }}
                onSave={onSave}
                onClose={vi.fn()}
              />
            </NativeThemeProvider>,
          )
        })
        await act(async () => {
          findByTestId(root, 'printer-bt-scan').props['onPress']()
        })
        await act(() => findByTestId(root, `printer-bt-pick-${address}`).props['onPress']())
        await act(() => findByTestId(root, 'printer-save-btn').props['onPress']())
        expect(onSave).toHaveBeenCalledWith({
          transport: 'bluetooth',
          bluetoothAddress: expected,
          printerName: 'ZQ521',
        })
        const sendZplBluetooth = vi.fn().mockResolvedValue({ sent: true, acknowledged: false })
        const driver = createAndroidLabelPrinterDriver(() => onSave.mock.calls[0]?.[0], {
          nativeModule: {
            sendZplBluetooth,
            sendZplTcp: vi.fn(),
            listPairedBluetoothPrinters: vi.fn(),
          },
        })
        await driver.printZpl({ label: 'Pallet', zpl: '^XA^XZ', copies: 1 })
        expect(sendZplBluetooth.mock.calls).toEqual([[expected, '^XA^XZ']])
      } finally {
        Platform.OS = os
        act(() => root.unmount())
      }
    },
  )

  it('wires ScanField Cam button to CameraScanModal, PrinterSetupModal to E1LabelPrinterModule, and native i18n formatting', async () => {
    const secureStore = createMemorySecureStore()
    const storage = createMemoryStorage()
    const sendZplTcp = vi.fn().mockResolvedValue({ sent: true, acknowledged: false })
    const sendZplBluetooth = vi.fn().mockResolvedValue({ sent: true, acknowledged: false })
    const nativePrinter: NativeLabelPrinterModule = {
      sendZplTcp,
      sendZplBluetooth,
      listPairedBluetoothPrinters: vi
        .fn()
        .mockResolvedValue([{ name: 'Zebra ZQ630', address: 'AA:BB:CC:DD:EE:FF' }]),
    }

    const { client } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))
    const e1: EnterpriseOne = {
      user: {
        userId: 'OP_ES',
        locale: 'es-MX',
        dateFormat: 'DMY',
        decimalFormat: ',',
      },
      client,
    }
    const spec = buildPhase12Spec()

    const root = createRoot()
    await act(async () => {
      root.render(
        <AndroidPlayerApp
          initialEnterpriseOne={e1}
          initialStacks={[spec]}
          nativePrinterModule={nativePrinter}
          renderCamera={(onBarcodeScanned) => (
            <Pressable onPress={() => onBarcodeScanned('CAM-9988')} testID="mock-camera-view" />
          )}
          runtimeEnv={createMemoryRuntimeEnv(storage, 'dev-12')}
          secureStore={secureStore}
        />,
      )
      await flushMicrotasks(10)
    })

    // Configure TCP printer from Launcher -> Printer Setup Modal
    await act(async () => {
      findByTestId(root, 'launcher-printer').props['onPress']()
      await flushMicrotasks(4)
    })
    await act(async () => {
      findByTestId(root, 'printer-tcp-host').props['onChangeText']('192.168.10.55')
      findByTestId(root, 'printer-tcp-port').props['onChangeText']('9100')
      await flushMicrotasks(2)
    })
    await act(async () => {
      findByTestId(root, 'printer-save-btn').props['onPress']()
      await flushMicrotasks(6)
    })
    expect(await loadLabelPrinterSettings(secureStore)).toEqual({
      transport: 'tcp',
      host: '192.168.10.55',
      port: 9100,
    })

    // Close printer modal and open localized Stack
    await act(async () => {
      findByTestId(root, 'printer-setup-sheet').props['onClose']?.()
      await flushMicrotasks(2)
    })
    const openBtn = findByTestId(root, 'launcher-app-phase12-warehouse').queryAll(
      (node) => typeof node.props['onPress'] === 'function',
    )[0]
    await act(async () => {
      openBtn?.props['onPress']()
      await flushMicrotasks(8)
    })

    const stackText = textOf(findByTestId(root, 'native-stack-phase12-warehouse'))
    expect(stackText).toContain('Transferencia de Almacén')
    expect(stackText).toContain('Escanear Artículo')
    expect(stackText).toContain('Imprimir Etiqueta')
    expect(stackText).toContain('15/04/2026')
    expect(stackText).toContain('1.234,5')

    // Tap Cam button on ScanField -> triggers CameraScanModal -> updates item state
    await act(async () => {
      findByTestId(root, 'field-scanItem-camera').props['onPress']()
      await flushMicrotasks(4)
    })
    await act(async () => {
      findByTestId(root, 'mock-camera-view').props['onPress']()
      await flushMicrotasks(8)
    })
    expect(findByTestId(root, 'field-scanItem').props['value']).toBe('CAM-9988')

    // Tap Print Label action -> sends rendered ZPL with scanned item over TCP :9100
    await act(async () => {
      findByTestId(root, 'btn-printBtn').props['onPress']()
      await flushMicrotasks(10)
    })
    expect(sendZplTcp).toHaveBeenCalledWith(
      '192.168.10.55',
      9100,
      expect.stringContaining('CAM-9988'),
      5000,
    )
    act(() => root.unmount())
  })

  it('validates printer settings, dispatches Bluetooth ZPL, generates E1LabelPrinterModule.kt, and shows MDM badge on sign-in', async () => {
    expect(validatePrinterSettings({ transport: 'tcp', host: '' })).toBeDefined()
    expect(
      validatePrinterSettings({ transport: 'bluetooth', bluetoothAddress: 'invalid' }),
    ).toBeDefined()
    expect(
      validatePrinterSettings({
        transport: 'bluetooth',
        bluetoothAddress: 'AA:BB:CC:DD:EE:FF',
      }),
    ).toBeUndefined()

    const sendZplBluetooth = vi.fn().mockResolvedValue({ sent: true, acknowledged: false })
    const btDriver = createAndroidLabelPrinterDriver(
      () => ({ transport: 'bluetooth', bluetoothAddress: 'AA:BB:CC:DD:EE:FF' }),
      {
        nativeModule: {
          sendZplTcp: vi.fn(),
          sendZplBluetooth,
          listPairedBluetoothPrinters: vi.fn().mockResolvedValue([]),
        },
      },
    )
    expect(await btDriver.printZpl({ label: 'Test', zpl: '^XA^FDTEST^FS^XZ', copies: 1 })).toEqual({
      acknowledged: false,
      detail: 'Sent to printer (unconfirmed)',
    })
    expect(sendZplBluetooth).toHaveBeenCalledWith('AA:BB:CC:DD:EE:FF', '^XA^FDTEST^FS^XZ')

    const ktSource = buildLabelPrinterModuleKt('org.acme.player')
    expect(ktSource).toContain('class E1LabelPrinterModule')
    expect(ktSource).toContain('fun sendZplTcp(')
    expect(ktSource).toContain('fun sendZplBluetooth(')
    expect(ktSource).toContain('00001101-0000-1000-8000-00805F9B34FB')
    expect(buildHardwarePackageKt('org.acme.player')).toContain(
      'E1LabelPrinterModule(reactContext)',
    )

    const store = createMemorySecureStore()
    await saveLabelPrinterSettings({ transport: 'tcp', host: '10.0.0.8', port: 9100 }, store)
    expect(await loadLabelPrinterSettings(store)).toEqual({
      transport: 'tcp',
      host: '10.0.0.8',
      port: 9100,
    })

    const signInRoot = createRoot()
    await act(async () => {
      signInRoot.render(
        <AndroidPlayerApp
          managedConfig={{
            aisBaseUrl: 'https://ais.managed.example.com',
            lockServerUrl: true,
          }}
          secureStore={store}
        />,
      )
      await flushMicrotasks(8)
    })
    expect(textOf(findByTestId(signInRoot, 'signin-mdm-managed'))).toContain(
      'Managed Device Policy Active',
    )
    act(() => signInRoot.unmount())
  })
})
