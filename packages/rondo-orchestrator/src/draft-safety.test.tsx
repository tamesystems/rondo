// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  buildScopedDraftStorageKey,
  computeSourceFingerprint,
  createOfflineStudioClient,
  currentWireSnapshot,
  hydrateScopedPatchDraft,
  loadScopedDraft,
  openWorkbenchDoc,
  OrchestratorStudio,
  saveScopedDraft,
  type DraftScope,
  type KeyValueStore,
  type StudioReadClient,
  type StudioSingleUdoResponse,
  type WirePatch,
} from './index.ts'

// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function clickButton(container: HTMLElement, text: string, role?: 'tab'): void {
  const selector = role ? `button[role="${role}"]` : 'button'
  const btn = Array.from(container.querySelectorAll<HTMLButtonElement>(selector)).find((b) =>
    b.textContent?.includes(text),
  )
  expect(btn, `Expected button "${text}"`).toBeDefined()
  btn?.click()
}

function sameNameRequest(mapping: string): Record<string, unknown> {
  return {
    name: 'Same request',
    type: 'ServiceRequest',
    subType: 'DATA_REQUEST',
    omwObjectName: 'SREQ_SAME',
    description: 'Same type, name and object',
    transformations: [{ input: mapping, output: 'F41021.LITM' }],
  }
}

function orchestrationMeta(
  options: { readonly swapped?: boolean; readonly description?: string } = {},
): Record<string, unknown> {
  const first = sameNameRequest('FROM_A')
  const second = sameNameRequest('FROM_B')
  return {
    name: 'ORCH_260101001',
    description: options.description ?? 'Original header',
    productCode: '41',
    orchestrationSteps: options.swapped ? [second, first] : [first, second],
  }
}

function makeSingle(metaData: Record<string, unknown>): StudioSingleUdoResponse {
  return {
    omwObjectName: 'ORCH_260101001',
    name: 'ORCH_InventoryTransfer',
    description: 'Draft safety fixture',
    udoType: 'ORCH',
    productCode: '41',
    lifecycle: 'shared',
    metaData,
    rawEnvelope: {},
  }
}

function clientWithMetaData(metaData: Record<string, unknown>): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    async getSingleUdo(udoType, omwObjectName) {
      if (omwObjectName === 'ORCH_260101001') {
        return makeSingle(metaData)
      }
      return base.getSingleUdo(udoType, omwObjectName)
    },
  }
}

function scopeForOffline(): DraftScope {
  return {
    serverOrigin: 'offline://studio-sandbox',
    environment: 'SANDBOX',
    user: 'local',
    componentId: 'orchestration',
    omwObjectName: 'ORCH_260101001',
  }
}

function createMemoryStore(): KeyValueStore & { readonly data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
    removeItem: (key) => {
      data.delete(key)
    },
  }
}

function transferBaseline(fromMarker = 'a', toMarker = 'c'): Record<string, unknown> {
  return {
    name: 'ORCH_Transfer',
    from: [
      { id: 'from-1', marker: fromMarker },
      { id: 'from-2', marker: 'b' },
    ],
    to: [{ id: 'to-1', marker: toMarker }],
  }
}

describe('R12 slice 3 draft safety', () => {
  const roots: { dispose(): void }[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    globalThis.localStorage?.clear()
  })

  it('refuses Keep edits when ID-less requests with different mappings are swapped', async () => {
    const original = orchestrationMeta()
    const swapped = orchestrationMeta({ swapped: true })
    const patch: WirePatch = {
      op: 'set',
      path: ['orchestrationSteps', 0, 'name'],
      value: 'Edited first request',
    }
    saveScopedDraft({
      scope: scopeForOffline(),
      baselineSnapshot: original,
      baseFingerprint: computeSourceFingerprint(original),
      patches: [patch],
      lifecycle: 'shared',
    })

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={clientWithMetaData(swapped)} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Baseline conflict')
    expect(container.textContent).not.toContain('Keep edits on latest baseline')
    expect(container.textContent).toContain('Export saved draft')
    expect(container.textContent).toContain('Reset draft to server')
    expect(container.textContent).not.toContain('Review changes (1)')
  })

  it('allows Keep edits after replay when the addressed structure is unchanged', async () => {
    const original = orchestrationMeta()
    const server = orchestrationMeta({ description: 'Changed header only' })
    const patch: WirePatch = {
      op: 'set',
      path: ['orchestrationSteps', 0, 'name'],
      value: 'Edited first request',
    }
    saveScopedDraft({
      scope: scopeForOffline(),
      baselineSnapshot: original,
      baseFingerprint: computeSourceFingerprint(original),
      patches: [patch],
      lifecycle: 'shared',
    })

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={clientWithMetaData(server)} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Baseline conflict')
    expect(container.textContent).toContain('Keep edits on latest baseline')
    expect(container.textContent).toContain('Edited first request')
    clickButton(container, 'Keep edits on latest baseline')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).not.toContain('Baseline conflict')
    expect(container.textContent).toContain('Review changes (1)')
    const saved = loadScopedDraft(scopeForOffline())
    expect(saved?.baseFingerprint).toBe(computeSourceFingerprint(server))
    expect(saved?.structureDigest).toEqual(expect.any(String))
  })

  it('covers both transfer endpoints in structureDigest and refuses changed endpoints', () => {
    const store = createMemoryStore()
    const scope: DraftScope = { ...scopeForOffline(), omwObjectName: 'ORCH_Transfer' }
    const transfer: WirePatch = {
      op: 'transfer',
      fromPath: ['from'],
      fromIndex: 0,
      path: ['to'],
      index: 0,
    }
    const baseline = transferBaseline()
    const saved = saveScopedDraft(
      {
        scope,
        baselineSnapshot: baseline,
        baseFingerprint: computeSourceFingerprint(baseline),
        patches: [transfer],
      },
      store,
    )
    expect(saved.ok).toBe(true)
    if (!saved.ok) {
      throw new Error('Expected the draft write to succeed')
    }
    expect(saved.structureDigest).toEqual(expect.any(String))

    const loaded = loadScopedDraft(scope, store)
    expect(loaded?.structureDigest).toBe(saved.structureDigest)

    const unchangedStructure = transferBaseline()
    const replayed = hydrateScopedPatchDraft(loaded!, {
      snapshot: unchangedStructure,
      fingerprint: 'server-fp-changed-only',
      lifecycle: 'shared',
    })
    expect(replayed.hasBaselineConflict).toBe(true)
    expect(replayed.replayError).toBeUndefined()
    expect(replayed.snapshot).not.toEqual(unchangedStructure)
    expect((replayed.snapshot['to'] as unknown[])[0]).toEqual({
      id: 'from-1',
      marker: 'a',
    })

    const sourceChanged = hydrateScopedPatchDraft(loaded!, {
      snapshot: transferBaseline('changed-source', 'c'),
      fingerprint: 'source-changed',
      lifecycle: 'shared',
    })
    expect(sourceChanged.hasBaselineConflict).toBe(true)
    expect(sourceChanged.snapshot).toEqual(transferBaseline('changed-source', 'c'))

    const destinationChanged = hydrateScopedPatchDraft(loaded!, {
      snapshot: transferBaseline('a', 'changed-destination'),
      fingerprint: 'destination-changed',
      lifecycle: 'shared',
    })
    expect(destinationChanged.hasBaselineConflict).toBe(true)
    expect(destinationChanged.snapshot).toEqual(transferBaseline('a', 'changed-destination'))
  })

  it('treats a draft without structureDigest as export/reset only and never applies it', async () => {
    const scope = scopeForOffline()
    const original = orchestrationMeta()
    const raw = {
      schemaVersion: 3,
      scope,
      baseFingerprint: 'stale-fp-v1',
      patches: [{ op: 'set', path: ['description'], value: 'Old draft edit' }],
      savedAt: '2026-12-15T00:00:00Z',
    }
    globalThis.localStorage.setItem(buildScopedDraftStorageKey(scope), JSON.stringify(raw))
    expect(loadScopedDraft(scope)?.structureDigest).toBeUndefined()

    const opened = openWorkbenchDoc({
      family: 'orchestration',
      single: makeSingle(original),
      savedDraft: loadScopedDraft(scope),
    })
    expect(opened.conflict?.reason).toBe('draft-structure-unverified')
    expect(opened.patches).toEqual([])
    expect(opened.conflict?.preservedDraft).toBeDefined()
    expect(currentWireSnapshot(opened)['description']).toBe('Original header')

    const onExport = vi.fn()
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <OrchestratorStudio
        studioClient={clientWithMetaData(original)}
        onExportGitBundle={onExport}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Baseline conflict')
    expect(container.textContent).not.toContain('Keep edits on latest baseline')
    expect(container.textContent).toContain('Export saved draft')
    expect(container.textContent).toContain('Reset draft to server')

    clickButton(container, 'Export saved draft')
    await flushMicrotasks()
    root.flush()
    expect(onExport).toHaveBeenCalledTimes(1)
    const bundle = onExport.mock.calls[0]?.[0] as { readonly files: Record<string, string> }
    expect(Object.values(bundle.files).join('\n')).toContain('Old draft edit')

    clickButton(container, 'Reset draft to server')
    await flushMicrotasks()
    root.flush()
    expect(loadScopedDraft(scope)).toBeUndefined()
    expect(container.textContent).not.toContain('Baseline conflict')
  })

  it('reports storage failures honestly and keeps the previous stored draft', () => {
    const backing = new Map<string, string>()
    const failing: KeyValueStore = {
      getItem: (key) => backing.get(key) ?? null,
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
      removeItem: (key) => {
        backing.delete(key)
      },
    }
    const scope = scopeForOffline()
    const baseline = orchestrationMeta()
    const result = saveScopedDraft(
      {
        scope,
        baselineSnapshot: baseline,
        baseFingerprint: computeSourceFingerprint(baseline),
        patches: [{ op: 'set', path: ['description'], value: 'Unsaved edit' }],
      },
      failing,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toMatch(/storage|store|write/i)
    }
    expect(backing.size).toBe(0)
  })

  it('never says Saved when the draft storage write fails', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={createOfflineStudioClient()} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    clickButton(container, 'Add Step')
    await flushMicrotasks()
    clickButton(container, '+ Rule')
    await flushMicrotasks()
    expect(container.textContent).toContain('Review changes (1)')

    vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    clickButton(container, 'Save draft')
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).not.toContain('Saved local draft')
    expect(container.textContent).toContain('Could not store local draft')
    expect(container.textContent).toContain('Review changes (1)')
  })
})
