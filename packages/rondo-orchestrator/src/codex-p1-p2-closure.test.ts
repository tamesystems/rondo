import { describe, expect, it } from 'vite-plus/test'

import { createOfflineStudioClient, readStudioComponentTree } from './core.ts'
import { parseOverlayPolicy } from './overlay-policy.ts'
import {
  assertEditableDocPatches,
  isVerifiedToolsVersion,
  openWorkbenchDoc,
  pushWorkbenchPatches,
} from './workbench-doc.ts'

describe('Codex P1 #7 & P2 #2 Closure — OverlayPolicy Wildcard Rejection & Save-Time Tools Evidence Revalidation', () => {
  it('P1 #7: parseOverlayPolicy rejects blanket wildcard patterns that suppress all drift', () => {
    for (const pattern of ['*', '**', '.*', '.+', '**/*', '.?', '^', '$', '[\\s\\S]*', '[^0]*']) {
      expect(() =>
        parseOverlayPolicy({
          version: 1,
          name: 'blanket',
          rules: [{ id: 'r1', reason: 'suppress all', pathPattern: pattern }],
        }),
      ).toThrow(/non-wildcard/i)
    }

    // Scoped path pattern still parses cleanly.
    const valid = parseOverlayPolicy({
      version: 1,
      name: 'scoped',
      rules: [{ id: 'r1', reason: 'allow target host', pathPattern: 'connection.host' }],
    })
    expect(valid.rules).toHaveLength(1)
  })

  it('P2 #2: assertEditableDocPatches revalidates restored draft patches once live toolsVersion resolves', async () => {
    const client = createOfflineStudioClient()
    const tree = await readStudioComponentTree(client, 'orchestration')
    const first = tree.items[0]
    expect(first).toBeDefined()
    if (first === undefined) {
      return
    }
    const single = await client.getSingleUdo('ORCH', first.omwObjectName)

    // Open doc before async live toolsVersion resolves, and add an unverified patch.
    const doc = openWorkbenchDoc({
      family: 'orchestration',
      single,
    })
    const patched = pushWorkbenchPatches(doc, [
      { op: 'set', path: ['unverifiedCustomWireField'], value: 'draft-value' },
    ])

    // Once live toolsVersion arrives, assertEditableDocPatches must fail closed before Save.
    const withLiveTools = { ...patched, toolsVersion: '9.2.26.2' }
    expect(() => assertEditableDocPatches(withLiveTools)).toThrow(/blocked|unverified|wire/i)
  })

  it('Round 4 P1-9: rejects malformed Tools versions and unverified live form_request wire paths', async () => {
    expect(isVerifiedToolsVersion('9.2-not-a-version')).toBe(false)
    expect(isVerifiedToolsVersion('9.2.26.2-beta')).toBe(false)
    expect(isVerifiedToolsVersion('unknown')).toBe(false)
    expect(isVerifiedToolsVersion('9.2.26.2')).toBe(true)
    expect(isVerifiedToolsVersion('9.2.26.2 (Offline Sandbox)')).toBe(true)

    const client = createOfflineStudioClient()
    const tree = await readStudioComponentTree(client, 'form_request')
    const first = tree.items[0]
    expect(first).toBeDefined()
    if (first === undefined) {
      return
    }
    const single = await client.getSingleUdo('SREQ', first.omwObjectName)
    const doc = openWorkbenchDoc({ family: 'form_request', single })
    const patched = pushWorkbenchPatches(doc, [
      { op: 'set', path: ['unknownLiveWireField'], value: 'injected' },
    ])
    const withLiveTools = { ...patched, toolsVersion: '9.2.26.2' }
    expect(() => assertEditableDocPatches(withLiveTools)).toThrow(/non-editable|wire/i)
  })
})
