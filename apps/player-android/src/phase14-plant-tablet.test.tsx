/** @jsxImportSource react */
import { act } from 'react'
import { createRoot, type Root, type TestInstance } from 'test-renderer'
import { describe, expect, it } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { type StackSpec } from '@tamesystems/rondo-stacks/core'
import { NativeStackRenderer, NativeThemeProvider } from '@tamesystems/rondo-ui-native'

import { AndroidPlayerApp } from './App.tsx'
import { parseOperatorBadge } from './auth/ShiftHandoffSheet.tsx'
import { createMemoryStackRuntimeEnv } from '@tamesystems/rondo-stacks/testing'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

describe('Phase 14 — Signature/GPS fields, keypad/TTS picking, tablet block parity & shift handoff', () => {
  it('renders signature, GPS geofence, tablet 2-col split, native chart filter, CSV import, hotkey F2, and TTS prompt', async () => {
    const spoken: string[] = []
    let emitKey: ((key: string) => void) | undefined

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'tablet-pod', title: 'Supervisor POD & Yard', targets: ['android', 'ios'] },
      initialCard: 'main',
      initialState: {
        sig: '',
        gps: '',
        selectedStatus: '',
        importedRows: [],
        hotkeyFired: false,
        orders: [
          { status: 'Open', amount: 120 },
          { status: 'Open', amount: 80 },
          { status: 'Held', amount: 300 },
        ],
      },
      orchestrations: {},
      cards: [
        {
          id: 'main',
          title: 'Delivery',
          speakOnEnter: 'Ready for proof of delivery for {{user.userId}}',
          blocks: [
            {
              kind: 'split',
              id: 'split1',
              left: [
                {
                  kind: 'form',
                  id: 'podForm',
                  fields: [
                    {
                      id: 'sigField',
                      kind: 'signature',
                      label: 'Receiver Signature',
                      stateKey: 'sig',
                    },
                    {
                      id: 'gpsField',
                      kind: 'location',
                      label: 'Yard GPS',
                      stateKey: 'gps',
                      geofence: { latitude: 39.9612, longitude: -82.9988, radiusMeters: 300 },
                    },
                  ],
                  actions: [],
                },
              ],
              right: [
                {
                  kind: 'chart',
                  id: 'chart1',
                  title: 'Orders by Status',
                  rowsPath: 'orders',
                  labelKey: 'status',
                  valueKey: 'amount',
                  aggregate: 'sum',
                  filterStateKey: 'selectedStatus',
                },
                {
                  kind: 'fileUpload',
                  id: 'upload1',
                  title: 'Count Sheet',
                  targetStateKey: 'importedRows',
                },
              ],
            },
            {
              kind: 'actions',
              id: 'act1',
              buttons: [
                {
                  id: 'quickConfirm',
                  label: 'Quick Confirm',
                  hotkey: 'F2',
                  variant: 'primary',
                  actions: [{ type: 'setState', key: 'hotkeyFired', value: true }],
                },
              ],
            },
          ],
        },
      ],
    }

    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = { user: { userId: 'SUP01' }, client }
    let latestState: Readonly<Record<string, unknown>> = {}

    const root = createRoot()
    await act(async () => {
      root.render(
        <NativeThemeProvider
          feedback={{
            notify: () => undefined,
            speak: (text) => spoken.push(text),
          }}
        >
          <NativeStackRenderer
            enterpriseOne={e1}
            isTablet
            onCaptureLocation={async () => ({
              latitude: 39.9613,
              longitude: -82.9987,
              accuracyMeters: 8,
            })}
            onImportSpreadsheet={async () => [{ item: 'A1' }, { item: 'B2' }]}
            onStateChange={(snap) => {
              latestState = snap.state
            }}
            scanner={{
              onHardwareKey: (listener) => {
                emitKey = listener
                return () => undefined
              },
            }}
            runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
            spec={spec}
          />
        </NativeThemeProvider>,
      )
      await flushMicrotasks(8)
    })

    // TTS prompt spoken on card entry
    expect(spoken).toEqual(['Ready for proof of delivery for SUP01'])

    // Tablet split renders side-by-side flexDirection: 'row'
    const splitStyle = findByTestId(root, 'block-split1').props['style'] as {
      flexDirection?: string
    }
    expect(splitStyle.flexDirection).toBe('row')

    // Signature field captures & displays Signed badge
    await act(async () => {
      findByTestId(root, 'field-sigField-input').props['onChangeText']('J. Operator')
      await flushMicrotasks(4)
    })
    expect(textOf(findByTestId(root, 'field-sigField-status'))).toContain('Signed: J. Operator')

    // GPS location field captures coordinates and checks yard geofence
    await act(async () => {
      findByTestId(root, 'field-gpsField-capture').props['onPress']()
      await flushMicrotasks(6)
    })
    expect(textOf(findByTestId(root, 'field-gpsField-geofence'))).toContain('In geofence')

    // Native chart renders & tapping a bar filters state
    await act(async () => {
      findByTestId(root, 'chart-chart1-bar-Held').props['onPress']()
      await flushMicrotasks(4)
    })
    expect(latestState['selectedStatus']).toBe('Held')

    // Native spreadsheet upload imports rows and updates badge
    await act(async () => {
      findByTestId(root, 'btn-import-upload1').props['onPress']()
      await flushMicrotasks(6)
    })
    expect(textOf(findByTestId(root, 'block-upload1'))).toContain('2 rows')

    // Physical keypad F2 hotkey executes Quick Confirm button
    expect(textOf(findByTestId(root, 'btn-quickConfirm'))).toContain('[F2]')
    await act(async () => {
      emitKey?.('F2')
      await flushMicrotasks(4)
    })
    expect(latestState['hotkeyFired']).toBe(true)
    act(() => root.unmount())
  })

  it('supports shared-device Shift Handoff via operator badge scan without resetting device setup', async () => {
    expect(parseOperatorBadge('OP:jsmith')).toEqual({ userId: 'JSMITH', raw: 'OP:jsmith' })
    expect(parseOperatorBadge('BADGE-4421')).toEqual({ userId: '4421', raw: 'BADGE-4421' })

    const { client } = createFakeOrchestrationClient(() => ({}))
    const initialE1: EnterpriseOne = {
      user: { userId: 'SHIFT1_OP', environment: 'JPD920' },
      client,
    }
    const switched: string[] = []

    const root = createRoot()
    await act(async () => {
      root.render(
        <AndroidPlayerApp
          initialEnterpriseOne={initialE1}
          initialStacks={[]}
          onSwitchOperator={async ({ userId }) => {
            switched.push(userId)
            return { user: { userId, environment: 'JPD920' }, client }
          }}
        />,
      )
      await flushMicrotasks(8)
    })

    // Open Shift Handoff sheet from Launcher
    await act(async () => {
      findByTestId(root, 'launcher-shift').props['onPress']()
      await flushMicrotasks(4)
    })
    // Scan incoming operator badge + enter PIN/password
    await act(async () => {
      findByTestId(root, 'shift-badge-scan').props['onChangeText']('OP:SHIFT2_OP')
      await flushMicrotasks(2)
    })
    await act(async () => {
      findByTestId(root, 'shift-badge-scan-submit').props['onPress']()
      findByTestId(root, 'shift-password').props['onChangeText']('1234')
      await flushMicrotasks(4)
    })
    await act(async () => {
      findByTestId(root, 'shift-submit-btn').props['onPress']()
      await flushMicrotasks(8)
    })

    expect(switched).toEqual(['SHIFT2_OP'])
    expect(textOf(findByTestId(root, 'launcher-context'))).toContain('SHIFT2_OP')
    act(() => root.unmount())
  })
})
