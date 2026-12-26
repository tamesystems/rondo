import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vite-plus/test'

import { applyStackPatch, HELD_ORDERS_STACK, parseStackSpec } from '@tamesystems/rondo-stacks/core'

import { buildAndroidProjectFiles } from '../../../../packages/rondo-packager/src/android-project.ts'
import { parseBakeArgs, resolveBakeTrustManifest } from '../../../../scripts/bake-stack.ts'
import { ejectStack, parseEjectArgs } from '../../../../scripts/eject-stack.ts'
import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { loadPublishedStackForRemix } from './remix-loader.ts'
import {
  buildDataServiceBinding,
  buildFormServiceBinding,
} from './studio/AddOrchestrationModal.tsx'
import { buildCopilotMessages, isCopilotProviderAllowed } from './studio/AiCopilotDrawer.tsx'

describe('Wave GC-7.4 5-Level Gentle Slope Cliff Closures', () => {
  it('Level 2: loadPublishedStackForRemix loads published F55STACKS entries and reports diff vs local draft', async () => {
    const base = createOfflineEnterpriseOne('BA_REMIX')
    const catalogE1 = {
      ...base,
      user: { ...base.user, environment: 'JDV920' },
      client: {
        ...base.client,
        invoke: async (name: string, payload: Record<string, unknown>) => {
          if (name === 'E1STACKS_ORCH_STACKLIST') {
            return {
              ServiceRequest1: {
                fs_DATABROWSE_F55STACKS: {
                  data: {
                    gridData: {
                      rowset: [
                        {
                          F55STACKS_KY: HELD_ORDERS_STACK.meta.id,
                          F55STACKS_DL01: 'Held Orders',
                          F55STACKS_DESC: 'Published held orders',
                          F55STACKS_CAT: 'Sales',
                          F55STACKS_OBNM: `${HELD_ORDERS_STACK.meta.id}_v1.2.0`,
                          F55STACKS_MODE: 'MUTATION',
                          F55STACKS_STAT: 'PUBLISHED',
                          F55STACKS_VER: '1.2.0',
                        },
                      ],
                    },
                  },
                },
              },
            }
          }
          if (name === 'E1STACKS_ORCH_GETSPEC') {
            return { text: JSON.stringify(HELD_ORDERS_STACK) }
          }
          return base.client.invoke(name, payload)
        },
      },
    }

    const res = await loadPublishedStackForRemix({
      enterpriseOne: catalogE1,
      stackId: HELD_ORDERS_STACK.meta.id,
      existingLocalSpec: {
        ...HELD_ORDERS_STACK,
        meta: { ...HELD_ORDERS_STACK.meta, title: 'Local Draft Title' },
      },
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.spec.meta.id).toBe(HELD_ORDERS_STACK.meta.id)
      expect(res.diffSummary).toContain('difference(s) vs local draft')
    }

    const missing = await loadPublishedStackForRemix({
      enterpriseOne: catalogE1,
      stackId: 'nonexistent-stack',
    })
    expect(missing.ok).toBe(false)
  })

  it('Level 3: AI Co-Pilot grounds on discovered JDE orchestrations, enforces corporate provider policy, and generalizes DataBrowse/Form starters', () => {
    const messages = buildCopilotMessages(HELD_ORDERS_STACK, [], 'Add item lookup', {
      discoveredOrchestrations: [
        {
          name: 'ORCH_CUSTOM_LOOKUP',
          description: 'Site custom lookup',
          inputFormat: 'inputs',
          inputs: [{ name: 'BranchPlant', type: 'String' }],
        },
      ],
    })
    expect(messages[0]?.content).toContain('ORCH_CUSTOM_LOOKUP')
    expect(messages[0]?.content).toContain('BranchPlant')

    expect(isCopilotProviderAllowed('azure-openai', ['azure-openai', 'oci-genai'])).toBe(true)
    expect(isCopilotProviderAllowed('openai-compatible', ['azure-openai', 'oci-genai'])).toBe(false)

    // Generalized DataBrowse starter works for any custom F55* table and normalizes column prefixes
    const ds = buildDataServiceBinding({
      targetName: 'f55999',
      targetType: 'table',
      label: '',
      returnControlIDs: 'mcu, litm, f55999.locn',
      maxPageSize: '200',
      existingKeys: [],
    })
    expect(ds?.binding.name).toBe('DATASERVICE_F55999')
    expect(ds?.binding.dataService?.returnControlIDs).toBe('F55999.MCU|F55999.LITM|F55999.LOCN')
    expect(ds?.binding.resultPath).toBe('fs_DATABROWSE_F55999.data.gridData.rowset')

    // Generalized Form Service starter works for any custom P55* form
    const fs = buildFormServiceBinding({
      formName: 'p55100_w55100a',
      version: 'ZJDE0001',
      action: 'C',
      label: '',
      returnControlIDs: '15',
      submitControlId: '12',
      maxPageSize: '50',
      existingKeys: [],
    })
    expect(fs?.binding.name).toBe('FORMSERVICE_P55100_W55100A')
    expect(fs?.binding.mode).toBe('mutation')
  })

  it('Level 4: StackPatch supports setDerived and removeDerived for visual derived-field authoring', () => {
    const added = applyStackPatch(HELD_ORDERS_STACK, {
      op: 'setDerived',
      key: 'heldCount',
      expr: { $count: 'orders' },
    })
    expect(added.ok).toBe(true)
    if (added.ok) {
      expect(added.spec.derived?.heldCount).toEqual({ $count: 'orders' })
      expect(parseStackSpec(added.spec).ok).toBe(true)

      const removed = applyStackPatch(added.spec, {
        op: 'removeDerived',
        key: 'heldCount',
      })
      expect(removed.ok).toBe(true)
      if (removed.ok) {
        expect(removed.spec.derived?.heldCount).toBeUndefined()
      }
    }
  })

  it('Level 5: standalone stack:eject, Android project export, and stack:bake --trust-key emit self-contained out-of-repo artifacts', () => {
    const parsedEject = parseEjectArgs(['held-orders', 'standalone-demo', '--standalone'])
    expect(typeof parsedEject).toBe('object')
    if (typeof parsedEject === 'object') {
      expect(parsedEject.standalone).toBe(true)
    }

    const dir = mkdtempSync(join(tmpdir(), 'rondo-standalone-eject-'))
    try {
      const files = ejectStack({
        root: dir,
        slug: 'standalone-demo',
        spec: HELD_ORDERS_STACK,
        standalone: true,
      })
      expect(files.length).toBeGreaterThan(5)
      const pkgText = readFileSync(join(dir, 'standalone-demo', 'package.json'), 'utf8')
      const viteText = readFileSync(join(dir, 'standalone-demo', 'vite.config.ts'), 'utf8')
      expect(pkgText).not.toContain('workspace:')
      expect(pkgText).not.toContain('catalog:')
      expect(viteText).not.toContain('../../packages')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }

    const androidFiles = buildAndroidProjectFiles({
      spec: HELD_ORDERS_STACK,
      version: '1.0.0',
      androidPackage: 'com.example.heldorders',
      normalizedAisUrl: 'https://ais.example.com',
      scannerPreset: 'zebra-datawedge',
    })
    expect(androidFiles['package.json']).not.toContain('workspace:')
    expect(androidFiles['package.json']).not.toContain('catalog:')

    const pubKeyHex = 'a'.repeat(64)
    const parsedBake = parseBakeArgs([
      'held-orders',
      `--trust-key=pd-2026=${pubKeyHex}`,
      '--trust-env=JPD920',
    ])
    expect(typeof parsedBake).toBe('object')
    if (typeof parsedBake === 'object') {
      const manifest = resolveBakeTrustManifest(parsedBake)
      expect(manifest?.publicKeys['pd-2026']).toBe(pubKeyHex)
      expect(manifest?.allowedEnvironments).toEqual(['JPD920'])
    }
  })
})
