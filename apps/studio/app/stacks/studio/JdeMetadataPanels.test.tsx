// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { describe, expect, it } from 'vite-plus/test'

import { JARGON_SERVICE, type EnterpriseOne } from '@tamesystems/rondo-host'
import {
  createStudioJdeMetadataFacade,
  type FormFieldSpec,
  type OrchestrationBinding,
} from '@tamesystems/rondo-stacks'

import { AddOrchestrationModal } from './AddOrchestrationModal.tsx'
import { FieldMetadataLookupBox } from './JdeMetadataPanels.tsx'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

async function flushUi(): Promise<void> {
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 15))
}

function makeE1(
  callAISService: NonNullable<EnterpriseOne['client']['callAISService']>,
): EnterpriseOne {
  return {
    user: { userId: 'BA_STUDIO', environment: 'JDV920', role: '*INV', locale: 'en_US' },
    client: {
      async invoke() {
        return { jde__status: 'SUCCESS' }
      },
      callAISService,
    },
  }
}

describe('Studio live JDE metadata UI panels', () => {
  it('looks up live F9210 DD alias, applies it to the field, and previews live F0005 UDC values', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    const e1 = makeE1(async (service, payload) => {
      if (service === JARGON_SERVICE) {
        return { requestedItems: [{ szDict: 'ZLOT', colTitle: 'Custom Lot Class' }] }
      }
      const target = (payload as { readonly targetName?: string }).targetName
      if (target === 'F9210') {
        return {
          fs_DATABROWSE_F9210: {
            data: {
              gridData: {
                rowset: [
                  {
                    F9210_DTAI: 'ZLOT',
                    F9210_DTAT: '2',
                    F9210_DTAS: '3',
                    F9210_SY: '41',
                    F9210_RT: 'L',
                    F9210_OWDI: 'Lot Classification',
                  },
                ],
              },
            },
          },
        }
      }
      if (target === 'F0005') {
        return {
          fs_DATABROWSE_F0005: {
            data: {
              gridData: {
                rowset: [
                  { F0005_KY: ' ', F0005_DL01: 'Released' },
                  { F0005_KY: 'Q', F0005_DL01: 'QA Quarantine' },
                ],
              },
            },
          },
        }
      }
      return {}
    })

    const facade = createStudioJdeMetadataFacade({ enterpriseOne: e1 })
    const field: FormFieldSpec = {
      id: 'fld-status',
      kind: 'select',
      label: 'Status',
      stateKey: 'status',
      udc: { sy: '41', rt: 'L' },
    }
    const patches: Partial<Omit<FormFieldSpec, 'id'>>[] = []

    root.render(
      <FieldMetadataLookupBox
        field={field}
        enterpriseOne={e1}
        metadataFacade={facade}
        onUpdateField={(patch) => patches.push(patch)}
        onWireUdcBinding={() => undefined}
      />,
    )
    root.flush()

    const ddInput = host.querySelector('#insp-field-live-dd') as HTMLInputElement | null
    expect(ddInput).not.toBeNull()
    if (ddInput) {
      ddInput.value = 'ZLOT'
      ddInput.dispatchEvent(new Event('input', { bubbles: true }))
    }
    root.flush()

    const buttons = Array.from(host.querySelectorAll('button'))
    const lookupBtn = buttons.find((btn) => btn.textContent?.includes('Lookup DD'))
    expect(lookupBtn).toBeDefined()
    lookupBtn?.click()
    await flushUi()

    expect(host.querySelector('[data-dd-lookup-status="ok"]')).not.toBeNull()
    expect(host.textContent).toContain('F9210 · Live')
    expect(host.textContent).toContain('Custom Lot Class')

    const applyBtn = Array.from(host.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('Apply ZLOT'),
    )
    expect(applyBtn).toBeDefined()
    applyBtn?.click()
    expect(patches).toHaveLength(1)
    expect(patches[0]).toMatchObject({
      ddAlias: 'ZLOT',
      label: 'Custom Lot Class',
      kind: 'select',
      maxLength: 3,
      udc: { sy: '41', rt: 'L' },
    })

    const previewUdcBtn = Array.from(host.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('Preview live F0005'),
    )
    expect(previewUdcBtn).toBeDefined()
    previewUdcBtn?.click()
    await flushUi()

    expect(host.querySelector('[data-udc-lookup-status="ok"]')).not.toBeNull()
    expect(host.textContent).toContain('blank')
    expect(host.textContent).toContain('QA Quarantine')

    root.dispose()
    host.remove()
  })

  it('surfaces View Security denial distinctly and allows built-in fallback apply', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    const e1 = makeE1(async () => ({
      sysErrors: [{ TITLE: 'View Security', DESC: 'User not authorized to browse F9210' }],
    }))
    const facade = createStudioJdeMetadataFacade({ enterpriseOne: e1 })
    const field: FormFieldSpec = {
      id: 'fld-lots',
      kind: 'text',
      label: 'Lot Status',
      stateKey: 'lots',
      ddAlias: 'LOTS',
      udc: { sy: '41', rt: 'L' },
    }
    const patches: Partial<Omit<FormFieldSpec, 'id'>>[] = []

    root.render(
      <FieldMetadataLookupBox
        field={field}
        enterpriseOne={e1}
        metadataFacade={facade}
        onUpdateField={(patch) => patches.push(patch)}
        onWireUdcBinding={() => undefined}
      />,
    )
    root.flush()

    const lookupBtn = Array.from(host.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('Lookup DD'),
    )
    lookupBtn?.click()
    await flushUi()

    expect(host.querySelector('[data-dd-lookup-status="denied"]')).not.toBeNull()
    expect(host.textContent).toContain('Denied (View Security)')
    const applyFallbackBtn = Array.from(host.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('Use built-in LOTS'),
    )
    expect(applyFallbackBtn).toBeDefined()
    applyFallbackBtn?.click()
    expect(patches[0]?.ddAlias).toBe('LOTS')

    root.dispose()
    host.remove()
  })

  it('searches live F9860 objects inside AddOrchestrationModal and wires selected view bindings', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    const e1 = makeE1(async () => ({
      fs_DATABROWSE_F9860: {
        data: {
          gridData: {
            rowset: [
              {
                F9860_OBNM: 'V4211A',
                F9860_MD: 'Sales Detail View',
                F9860_FUNO: 'BSVW',
                F9860_SY: '42',
              },
            ],
          },
        },
      },
    }))
    const facade = createStudioJdeMetadataFacade({ enterpriseOne: e1 })
    let added: { readonly key: string; readonly binding: OrchestrationBinding } | undefined

    root.render(
      <AddOrchestrationModal
        client={e1.client}
        metadataFacade={facade}
        existingKeys={[]}
        initialSourceKind="dataService"
        onAdd={(key, binding) => {
          added = { key, binding }
        }}
        onClose={() => undefined}
      />,
    )
    root.flush()

    const searchBtn = Array.from(host.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('Search catalog'),
    )
    expect(searchBtn).toBeDefined()
    searchBtn?.click()
    await flushUi()

    expect(host.textContent).toContain('F9860 · Live')
    const pickBtn = Array.from(host.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('V4211A'),
    )
    expect(pickBtn).toBeDefined()
    pickBtn?.click()
    root.flush()

    const submitBtn = Array.from(host.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('Add table query'),
    )
    expect(submitBtn).toBeDefined()
    submitBtn?.click()

    expect(added?.binding.dataService?.targetName).toBe('V4211A')
    expect(added?.binding.dataService?.targetType).toBe('view')

    root.dispose()
    host.remove()
  })
})
