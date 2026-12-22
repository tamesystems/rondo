/** @jsxImportSource react */
import { act } from 'react'
import { createRoot, type Root, type TestInstance } from 'test-renderer'
import { describe, expect, it, vi } from 'vite-plus/test'

import { type StackSpec } from '@tamesystems/rondo-stacks/core'

import { NativeStackRenderer, NativeThemeProvider, ScanField } from './index.ts'
import { createMemoryStackRuntimeEnv } from '@tamesystems/rondo-stacks/testing'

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

describe('slice-2c: F3 native ScanField single accumulateSuffix evaluation', () => {
  it('AT6 (F3): evaluates accumulateSuffix once on untrimmed nativeEvent.text and dispatches "A." for "A. "', async () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'scan-suffix-test', title: 'Scan Suffix' },
      orchestrations: {},
      initialState: { barcode: '', dispatched: '' },
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Scan',
          blocks: [
            {
              kind: 'form',
              id: 'scan-form',
              fields: [
                {
                  id: 'scan',
                  kind: 'scan',
                  label: 'Location Barcode',
                  stateKey: 'barcode',
                  accumulateSuffix: '.',
                  onScan: [{ type: 'setState', key: 'dispatched', value: { $state: 'barcode' } }],
                },
              ],
              actions: [],
            },
          ],
        },
      ],
    }

    const root = makeRoot()
    let latestState: Readonly<Record<string, unknown>> = {}
    const e1 = {
      user: { userId: 'WH_OP', environment: 'JDV920' },
      client: {
        async invoke() {
          return {}
        },
      },
    }

    try {
      act(() => {
        root.render(
          <NativeThemeProvider mode="light">
            <NativeStackRenderer
              enterpriseOne={e1}
              onStateChange={(snap) => {
                latestState = snap.state
              }}
              runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
              spec={spec}
            />
          </NativeThemeProvider>,
        )
      })
      await act(async () => {
        await Promise.resolve()
      })

      const scanInput = findByTestId(root, 'field-scan')

      // Actual trailing dot accumulates without dispatching onScan
      await act(async () => {
        scanInput.props.onSubmitEditing({ nativeEvent: { text: 'A.' } })
        await Promise.resolve()
      })
      expect(latestState['dispatched']).toBe('')

      // Trailing space after dot ("A. ") does NOT end with "." on the untrimmed buffer:
      // accumulateSuffix must be evaluated once and dispatch "A."
      await act(async () => {
        scanInput.props.onSubmitEditing({ nativeEvent: { text: 'A. ' } })
        await Promise.resolve()
      })
      expect(latestState['dispatched']).toBe('A.')
      expect(latestState['barcode']).toBe('A.')
    } finally {
      act(() => {
        root.unmount()
      })
    }
  })

  it('keeps standalone ScanField accumulateSuffix and clearOnScan behavior intact', () => {
    const onScan = vi.fn()
    const onChangeText = vi.fn()
    const root = makeRoot()
    try {
      act(() => {
        root.render(
          <NativeThemeProvider mode="light">
            <ScanField
              accumulateSuffix="."
              clearOnScan
              label="Standalone Scan"
              onChangeText={onChangeText}
              onScan={onScan}
              testID="standalone-scan"
              value="A. "
            />
          </NativeThemeProvider>,
        )
      })
      const input = findByTestId(root, 'standalone-scan')
      act(() => {
        input.props.onSubmitEditing({ nativeEvent: { text: 'A.' } })
      })
      expect(onScan).not.toHaveBeenCalled()

      act(() => {
        input.props.onSubmitEditing({ nativeEvent: { text: 'A. ' } })
      })
      expect(onScan).toHaveBeenCalledWith('A.')
      expect(onChangeText).toHaveBeenCalledWith('')
    } finally {
      act(() => {
        root.unmount()
      })
    }
  })
})
