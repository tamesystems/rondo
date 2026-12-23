/** @jsxImportSource react */
import { act } from 'react'
import { createRoot, type Root, type TestInstance } from 'test-renderer'
import { describe, expect, it, vi } from 'vite-plus/test'

import { CheckpointWriteError, type JournalStore } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import type { StackRuntimeEnv } from '@tamesystems/rondo-stacks/core'
import { NativeThemeProvider } from '@tamesystems/rondo-ui-native'

import { PrinterSetupModal } from './PrinterSetupModal.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function createStrictStore() {
  const store = createMemoryJournalStore({ durability: 'strict' })
  const claimSpy = vi.spyOn(store, 'claim')
  return { store, claimSpy }
}

function createRuntimeEnv(
  journalStore: JournalStore,
  effectMode: StackRuntimeEnv['effectMode'] = 'live',
): StackRuntimeEnv {
  return {
    effectMode,
    ownerId: 'printer-setup-test',
    now: () => 1_700_000_000_000,
    locks: () => undefined,
    storage: () => undefined,
    journalStore,
    mutationDurability: 'strict',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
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

async function flushMicrotasks(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

describe('PrinterSetupModal durable print gateway (R10.1)', () => {
  it('claims a durable print intent, dispatches via executeIntent, and settles on acknowledged receipt', async () => {
    const { store, claimSpy } = createStrictStore()
    const printZpl = vi.fn().mockResolvedValue({ acknowledged: true })
    const root = createRoot()
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <PrinterSetupModal
            open
            settings={{ transport: 'tcp', host: '192.168.10.42', port: 9100 }}
            printerDriver={{ printZpl }}
            runtimeEnv={createRuntimeEnv(store)}
            onSave={vi.fn()}
            onClose={vi.fn()}
          />
        </NativeThemeProvider>,
      )
    })

    await act(async () => {
      findByTestId(root, 'printer-test-btn').props['onPress']()
      await flushMicrotasks()
    })

    expect(claimSpy).toHaveBeenCalledTimes(1)
    expect(printZpl).toHaveBeenCalledTimes(1)
    expect(textOf(findByTestId(root, 'printer-setup-status'))).toContain('Test label printed.')
    expect(await store.read('printer-setup-test:tcp:192.168.10.42:9100')).toBeNull()
    act(() => root.unmount())
  })

  it('retains uncertain claim on unacknowledged print and blocks silent retries on repeat press', async () => {
    const { store } = createStrictStore()
    const printZpl = vi.fn().mockResolvedValue({ acknowledged: false })
    const root = createRoot()
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <PrinterSetupModal
            open
            settings={{ transport: 'tcp', host: '192.168.10.42', port: 9100 }}
            printerDriver={{ printZpl }}
            runtimeEnv={createRuntimeEnv(store)}
            onSave={vi.fn()}
            onClose={vi.fn()}
          />
        </NativeThemeProvider>,
      )
    })

    await act(async () => {
      findByTestId(root, 'printer-test-btn').props['onPress']()
      await flushMicrotasks()
    })

    expect(printZpl).toHaveBeenCalledTimes(1)
    expect(textOf(findByTestId(root, 'printer-setup-status'))).toContain(
      'Test label sent to printer (not confirmed). Check the printer before reprinting.',
    )
    const retained = await store.read('printer-setup-test:tcp:192.168.10.42:9100')
    expect(retained?.status).toBe('uncertain')

    // Second tap MUST be blocked by the unresolved claim with zero additional printZpl calls.
    await act(async () => {
      findByTestId(root, 'printer-test-btn').props['onPress']()
      await flushMicrotasks()
    })
    expect(printZpl).toHaveBeenCalledTimes(1)

    // Confirmation banner displays the attempt token and survives closing & re-opening the modal.
    expect(textOf(findByTestId(root, 'printer-reconcile-token'))).toContain(retained!.attemptId)
    const runtimeEnv = createRuntimeEnv(store)
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <PrinterSetupModal
            open={false}
            settings={{ transport: 'tcp', host: '192.168.10.42', port: 9100 }}
            printerDriver={{ printZpl }}
            runtimeEnv={runtimeEnv}
            onSave={vi.fn()}
            onClose={vi.fn()}
          />
        </NativeThemeProvider>,
      )
      await flushMicrotasks()
    })
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <PrinterSetupModal
            open
            settings={{ transport: 'tcp', host: '192.168.10.42', port: 9100 }}
            printerDriver={{ printZpl }}
            runtimeEnv={runtimeEnv}
            onSave={vi.fn()}
            onClose={vi.fn()}
          />
        </NativeThemeProvider>,
      )
      await flushMicrotasks()
    })
    expect(textOf(findByTestId(root, 'printer-reconcile-token'))).toContain(retained!.attemptId)

    // Operator chooses "Did not print — reset" -> clears claim and unlocks Print Test Label.
    await act(async () => {
      findByTestId(root, 'printer-reconcile-reset').props['onPress']()
      await flushMicrotasks()
    })
    expect(await store.read('printer-setup-test:tcp:192.168.10.42:9100')).toBeNull()
    expect(
      root.container.queryAll((node) => node.props['testID'] === 'printer-reconcile-banner'),
    ).toHaveLength(0)

    // Second test print now runs cleanly, settles uncertain again, and operator confirms "Label printed".
    await act(async () => {
      findByTestId(root, 'printer-test-btn').props['onPress']()
      await flushMicrotasks()
    })
    expect(printZpl).toHaveBeenCalledTimes(2)
    const secondClaim = await store.read('printer-setup-test:tcp:192.168.10.42:9100')
    expect(secondClaim?.status).toBe('uncertain')
    expect(textOf(findByTestId(root, 'printer-reconcile-token'))).toContain(secondClaim!.attemptId)

    await act(async () => {
      findByTestId(root, 'printer-reconcile-confirm').props['onPress']()
      await flushMicrotasks()
    })
    expect(await store.read('printer-setup-test:tcp:192.168.10.42:9100')).toBeNull()
    expect(textOf(findByTestId(root, 'printer-setup-status'))).toContain(
      'Test label confirmed. Printer is ready.',
    )

    // Subsequent test print after "Label printed" confirmation is not permanently locked out.
    printZpl.mockResolvedValueOnce({ acknowledged: true })
    await act(async () => {
      findByTestId(root, 'printer-test-btn').props['onPress']()
      await flushMicrotasks()
    })
    expect(printZpl).toHaveBeenCalledTimes(3)
    expect(textOf(findByTestId(root, 'printer-setup-status'))).toContain('Test label printed.')
    act(() => root.unmount())
  })

  it('negative control: claim failure, missing runtimeEnv, or non-live mode produces zero printZpl calls', async () => {
    const { store } = createStrictStore()
    const failingStore = createMemoryJournalStore({ durability: 'strict' })
    vi.spyOn(failingStore, 'claim').mockRejectedValue(
      new CheckpointWriteError('SQLite storage full'),
    )
    const printZpl = vi.fn().mockResolvedValue({ acknowledged: true })
    const root = createRoot()

    // 1. Claim failure
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <PrinterSetupModal
            open
            settings={{ transport: 'tcp', host: '192.168.10.42', port: 9100 }}
            printerDriver={{ printZpl }}
            runtimeEnv={createRuntimeEnv(failingStore)}
            onSave={vi.fn()}
            onClose={vi.fn()}
          />
        </NativeThemeProvider>,
      )
    })
    await act(async () => {
      findByTestId(root, 'printer-test-btn').props['onPress']()
      await flushMicrotasks()
    })
    expect(printZpl).toHaveBeenCalledTimes(0)
    expect(textOf(findByTestId(root, 'printer-setup-status'))).toContain('SQLite storage full')

    // 2. Missing runtimeEnv
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <PrinterSetupModal
            open
            settings={{ transport: 'tcp', host: '192.168.10.42', port: 9100 }}
            printerDriver={{ printZpl }}
            onSave={vi.fn()}
            onClose={vi.fn()}
          />
        </NativeThemeProvider>,
      )
    })
    await act(async () => {
      findByTestId(root, 'printer-test-btn').props['onPress']()
      await flushMicrotasks()
    })
    expect(printZpl).toHaveBeenCalledTimes(0)
    expect(textOf(findByTestId(root, 'printer-setup-status'))).toContain(
      'Durable storage is unavailable; test label was not sent.',
    )

    // 3. Demo mode
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <PrinterSetupModal
            open
            settings={{ transport: 'tcp', host: '192.168.10.42', port: 9100 }}
            printerDriver={{ printZpl }}
            runtimeEnv={createRuntimeEnv(store, 'demo')}
            onSave={vi.fn()}
            onClose={vi.fn()}
          />
        </NativeThemeProvider>,
      )
    })
    await act(async () => {
      findByTestId(root, 'printer-test-btn').props['onPress']()
      await flushMicrotasks()
    })
    expect(printZpl).toHaveBeenCalledTimes(0)
    expect(textOf(findByTestId(root, 'printer-setup-status'))).toContain(
      'Test printing is disabled outside live mode; no label was sent.',
    )

    act(() => root.unmount())
  })
})
