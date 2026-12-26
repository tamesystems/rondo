/** @jsxImportSource react */
import { act, type ReactElement } from 'react'
import { DeviceEventEmitter } from 'react-native'
import { createRoot, type Root, type TestInstance } from 'test-renderer'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  computeRolloutBucket,
  createFleetTelemetryCollector,
  encodeSignatureRasterPng,
  lintStackSpec,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'
import {
  NativeStackRenderer,
  NativeThemeProvider,
  SignatureField,
} from '@tamesystems/rondo-ui-native'

import { injectHardwareKeyDispatcherInMainActivity } from '../plugins/withE1HardwareAndMdm.ts'
import {
  buildIosEnterpriseBridgeM,
  buildIosEnterpriseModuleSwift,
} from '../plugins/withE1IosEnterprise.ts'

import { AndroidPlayerApp } from './App.tsx'
import { filterAndroidCatalogStacks } from './catalog.ts'
import { instrumentEnterpriseOneTelemetry } from './FleetDiagnosticsModal.tsx'
import {
  authenticateExpoBiometric,
  captureExpoLocation,
  HARDWARE_KEY_EVENT,
  pickExpoSpreadsheet,
  shareExpoPdfDataUri,
  speakExpoText,
  subscribeHardwareKeys,
} from './hardware/device-bridges.ts'
import { createMemoryStackRuntimeEnv } from '@tamesystems/rondo-stacks/testing'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

function mount(element: ReactElement): Root {
  const root = createRoot()
  roots.push(root)
  act(() => {
    root.render(element)
  })
  return root
}

function findByTestId(root: Root, testID: string): TestInstance {
  const matches = root.container.queryAll((node) => node.props['testID'] === testID)
  if (matches.length === 0) {
    throw new Error(`No node found with testID="${testID}"`)
  }
  return matches[0]!
}

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

const UBE_STACK: StackSpec = {
  version: 1,
  meta: {
    id: 'ube-report-demo',
    title: 'Packing Slip Print',
    targets: ['e1', 'android', 'ios'],
    watchlistAlerts: [{ watchlistId: 'WL_HELD_ORDERS', label: 'Held Orders', minCount: 1 }],
  },
  orchestrations: {},
  initialState: { driverSig: '' },
  initialCard: 'main',
  cards: [
    {
      id: 'main',
      title: 'Print Slip',
      blocks: [
        {
          kind: 'actions',
          id: 'act-1',
          buttons: [
            {
              id: 'btn-ube',
              label: 'Run Packing Slip UBE',
              variant: 'primary',
              hotkey: 'F5',
              actions: [
                {
                  type: 'runUbe',
                  reportName: 'R42565',
                  reportVersion: 'XJDE0001',
                  targetStateKey: 'lastSlip',
                  downloadPdf: true,
                },
              ],
            },
          ],
        },
      ],
    },
  ],
}

describe('Phase 17 — Native Device Bridges, Canvas Signature, UBE PDF, Alerts & Fleet Rollout', () => {
  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => {
        root.unmount()
      })
    }
  })

  it('encodes valid binary PNGs from freehand signature strokes and triggers SignatureField Save PNG', () => {
    const png = encodeSignatureRasterPng([
      [
        { x: 10, y: 20 },
        { x: 120, y: 40 },
      ],
    ])
    // Valid PNG magic header bytes: 89 50 4E 47 0D 0A 1A 0A
    expect(Array.from(png.bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    expect(png.dataUri.startsWith('data:image/png;base64,')).toBe(true)

    const onChange = vi.fn()
    const onCaptureSignaturePng = vi.fn()
    const tree = mount(
      <NativeThemeProvider>
        <SignatureField
          label="Receiver Signature"
          onCaptureSignaturePng={onCaptureSignaturePng}
          onChange={onChange}
          testID="sig-test"
          value=""
        />
      </NativeThemeProvider>,
    )
    const pad = findByTestId(tree, 'sig-test-pad')
    act(() => {
      pad.props.onResponderGrant({ nativeEvent: { locationX: 20, locationY: 40 } })
      pad.props.onResponderMove({ nativeEvent: { locationX: 160, locationY: 50 } })
    })
    const saveBtn = findByTestId(tree, 'sig-test-save-png')
    act(() => {
      saveBtn.props.onPress()
    })
    expect(onCaptureSignaturePng).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(expect.stringMatching(/^data:image\/png;base64,/))
  })

  it('bridges Expo Location, Speech, DocumentPicker, LocalAuthentication, PDF Sharing, and Android/iOS native plugins', async () => {
    const gps = await captureExpoLocation({
      requestForegroundPermissionsAsync: async () => ({ status: 'granted' }),
      getCurrentPositionAsync: async () => ({
        coords: { latitude: 40.09, longitude: -83.01, accuracy: 8 },
      }),
    })
    expect(gps).toEqual({ latitude: 40.09, longitude: -83.01, accuracyMeters: 8 })

    const spoken: string[] = []
    const didSpeak = await speakExpoText('Scan bin A01', {
      overrideModule: { speak: (text) => spoken.push(text) },
    })
    expect(didSpeak).toBe(true)
    expect(spoken).toEqual(['Scan bin A01'])

    const csv = await pickExpoSpreadsheet({
      pickerModule: {
        getDocumentAsync: async () => ({
          canceled: false,
          assets: [{ name: 'counts.csv', uri: 'file:///counts.csv' }],
        }),
      },
      readFileText: async () => 'ITEM,QTY\nITEM-1,12\nITEM-2,4\n',
    })
    expect(csv).toEqual({
      fileName: 'counts.csv',
      rows: [
        { ITEM: 'ITEM-1', QTY: '12' },
        { ITEM: 'ITEM-2', QTY: '4' },
      ],
    })

    const bio = await authenticateExpoBiometric('Unlock shift', {
      hasHardwareAsync: async () => true,
      isEnrolledAsync: async () => true,
      authenticateAsync: async () => ({ success: true }),
    })
    expect(bio.ok).toBe(true)

    const shared: string[] = []
    const okShare = await shareExpoPdfDataUri(
      'R42565.pdf',
      'data:application/pdf;base64,JVBERi0=',
      {
        writeBase64File: async (name) => `file:///cache/${name}`,
        shareFile: async (uri) => {
          shared.push(uri)
        },
      },
    )
    expect(okShare).toBe(true)
    expect(shared).toEqual(['file:///cache/R42565.pdf'])

    const keys: string[] = []
    const unsub = subscribeHardwareKeys((k) => keys.push(k))
    DeviceEventEmitter.emit(HARDWARE_KEY_EVENT, 'F3')
    unsub()
    expect(keys).toEqual(['F3'])

    // Verify Android MainActivity dispatchKeyEvent injection & iOS Swift enterprise modules
    const patchedKt = injectHardwareKeyDispatcherInMainActivity(
      'package org.e1pages.player\nclass MainActivity {\n}\n',
    )
    expect(patchedKt).toContain('KEYCODE_F1')
    expect(patchedKt).toContain('E1HardwareKey')

    const swift = buildIosEnterpriseModuleSwift()
    const bridge = buildIosEnterpriseBridgeM()
    expect(swift).toContain('com.apple.configuration.managed')
    expect(swift).toContain('NWConnection')
    expect(swift).toContain('EAAccessoryManager')
    expect(swift).toContain('"sent": true, "acknowledged": false')
    expect(bridge).toContain('RCT_EXTERN_MODULE(E1ManagedConfig')
    expect(bridge).toContain('RCT_EXTERN_MODULE(E1LabelPrinter')
  })

  it('validates and runs declarative runUbe actions with inline Native PDF preview & Share', async () => {
    const badSpec: StackSpec = {
      ...UBE_STACK,
      cards: [
        {
          id: 'main',
          title: 'Bad',
          blocks: [
            {
              kind: 'actions',
              id: 'a1',
              buttons: [
                {
                  id: 'b1',
                  label: 'Bad UBE',
                  actions: [{ type: 'runUbe', reportName: 'NOT_A_UBE', reportVersion: '' }],
                },
              ],
            },
          ],
        },
      ],
    }
    const badCodes = lintStackSpec(badSpec).map((f) => f.code)
    expect(badCodes).toContain('INVALID_UBE_ACTION')
    expect(lintStackSpec(UBE_STACK).filter((f) => f.severity === 'error')).toEqual([])

    const pdfBytes = new TextEncoder().encode('%PDF-1.7')
    const callAISService = vi.fn(async (service: string) => {
      if (service === '/report/execute.ais') {
        return { jobNumber: '90012', executionServer: 'ENTSRV01' }
      }
      if (service === '/dataservice.ais') {
        return {
          fs_DATABROWSE_F986110: {
            data: {
              gridData: {
                rowset: [
                  {
                    F986110_JCJOBNBR: '90012',
                    F986110_JCJOBSTS: 'D',
                    F986110_JCFNDFUF2: 'R42565_XJDE0001',
                    F986110_JCEXEHOST: 'ENTSRV01',
                  },
                ],
              },
            },
          },
        }
      }
      if (service === '/report/download.ais') {
        return { bytes: pdfBytes, mimeType: 'application/pdf', fileName: 'R42565_90012.pdf' }
      }
      return {}
    })
    const e1: EnterpriseOne = {
      user: { userId: 'OP100', environment: 'JPD920' },
      client: { invoke: vi.fn(async () => ({})), callAISService },
    }
    const onSharePdf = vi.fn()

    const tree = mount(
      <NativeThemeProvider>
        <NativeStackRenderer
          enterpriseOne={e1}
          onSharePdf={onSharePdf}
          runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
          spec={UBE_STACK}
        />
      </NativeThemeProvider>,
    )

    const ubeBtn = findByTestId(tree, 'btn-btn-ube')
    await act(async () => {
      ubeBtn.props.onPress()
      await flushMicrotasks()
    })

    const shareBtn = findByTestId(tree, 'native-pdf-share-btn')
    act(() => {
      shareBtn.props.onPress()
    })
    expect(onSharePdf).toHaveBeenCalledWith(
      'R42565_90012.pdf',
      expect.stringMatching(/^data:application\/pdf;base64,/),
    )
  })

  it('filters catalog stacks by canary rollout ring and wires Alerts, Biometric Unlock, and Fleet Diagnostics in AndroidPlayerApp', async () => {
    const stackId = 'canary-stack'
    // Find one device inside 10% bucket and one outside 10% bucket deterministically
    let inDevice = 'dev-0'
    let outDevice = 'dev-0'
    for (let i = 0; i < 500; i += 1) {
      const id = `zebra-tc58-${i}`
      const bucket = computeRolloutBucket(id, stackId)
      if (bucket < 10) {
        inDevice = id
      } else {
        outDevice = id
      }
    }
    const canarySpec: StackSpec = {
      ...UBE_STACK,
      meta: { ...UBE_STACK.meta, id: stackId, rollout: { ring: 'canary', percentage: 10 } },
    }
    expect(filterAndroidCatalogStacks([canarySpec], { deviceId: inDevice }).eligible).toHaveLength(
      1,
    )
    expect(filterAndroidCatalogStacks([canarySpec], { deviceId: outDevice }).eligible).toHaveLength(
      0,
    )

    const exported: string[] = []
    const e1: EnterpriseOne = {
      user: { userId: 'OP_FLOOR', environment: 'JPD920' },
      client: {
        invoke: vi.fn(async () => ({ jde__status: 'SUCCESS' })),
        callAISService: vi.fn(async (service: string) => {
          if (service === '/watchlist.ais') {
            return { records: 6, warningThreshold: 3, criticalThreshold: 10, name: 'Held Orders' }
          }
          if (service === '/notification/discover.ais') {
            return {
              notifications: [
                {
                  omwObjectName: 'NTF_1',
                  name: 'Low Stock Alert',
                  description: 'Bin A01 below reorder point',
                },
              ],
            }
          }
          return {}
        }),
      },
    }

    const tree = mount(
      <AndroidPlayerApp
        deviceId={inDevice}
        initialEnterpriseOne={e1}
        initialStacks={[UBE_STACK]}
        onExportDiagnosticsBundle={(json) => {
          exported.push(json)
        }}
      />,
    )

    // 1. Open Alerts bell drawer -> verifies Watchlist + Notification Center rows
    const alertsBtn = findByTestId(tree, 'launcher-alerts')
    await act(async () => {
      alertsBtn.props.onPress()
      await flushMicrotasks()
    })
    expect(findByTestId(tree, 'alert-wl-WL_HELD_ORDERS')).toBeTruthy()
    expect(findByTestId(tree, 'alert-ntf-NTF_1')).toBeTruthy()

    // 2. Open Fleet Diagnostics -> export PII-redacted bundle
    const diagBtn = findByTestId(tree, 'launcher-diagnostics')
    act(() => {
      diagBtn.props.onPress()
    })
    const exportBtn = findByTestId(tree, 'diag-export-btn')
    await act(async () => {
      exportBtn.props.onPress()
      await flushMicrotasks()
    })
    expect(exported).toHaveLength(1)
    const parsedBundle = JSON.parse(exported[0]!) as {
      deviceId: string
      environment: string
      fleetHealth: { totalCalls: number }
    }
    expect(parsedBundle.deviceId).toMatch(/^dev-[0-9a-f]{16}$/)
    expect(parsedBundle.deviceId).not.toBe(inDevice)
    expect(parsedBundle.environment).toBe('JPD920')
    expect(parsedBundle.fleetHealth.totalCalls).toBe(0)
  })

  it('GC-9.3: instrumentEnterpriseOneTelemetry forwards dispatchOptions (beforeSend, fence, mode) and preserves supportsOrchestrationVersion', async () => {
    const receivedOptions: unknown[] = []
    const baseClient: EnterpriseOne['client'] = {
      supportsDispatchBarrier: true,
      supportsOrchestrationVersion: true,
      invoke: vi.fn(async (_name, _payload, options) => {
        receivedOptions.push(options)
        return { jde__status: 'SUCCESS', ok: true }
      }),
    }
    const baseE1: EnterpriseOne = {
      user: { userId: 'OP_FLOOR', environment: 'JPD920' },
      client: baseClient,
    }
    const collector = createFleetTelemetryCollector()
    const instrumented = instrumentEnterpriseOneTelemetry(baseE1, collector)
    expect(instrumented.client.supportsDispatchBarrier).toBe(true)
    expect(instrumented.client.supportsOrchestrationVersion).toBe(true)

    const beforeSend = vi.fn(() => true)
    const dispatchOptions = {
      beforeSend,
      mode: 'mutation' as const,
      version: 'v3' as const,
    }
    await instrumented.client.invoke('ORCH_POST_TRANSFER', { inputs: [] }, dispatchOptions)
    expect(receivedOptions).toEqual([dispatchOptions])
    expect(collector.summarize().totalCalls).toBe(1)
  })
})
