// @vitest-environment happy-dom

import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type { FormFieldSpec, StackBlock, StackSpec } from '@tamesystems/rondo-stacks'

import {
  bakeAndroidProjectBrowserZip,
  buildAndroidExportCommands,
  defaultAndroidPackageForStack,
  inspectAndroidExportReadiness,
} from './android-export.ts'
import { ExportHandoffModal } from './ExportHandoffModal.tsx'
import { buildHandheldPoReceivingStack } from './handheld-templates.ts'
import {
  renderMobileCardTemplateEditor,
  renderQuantityFieldConfig,
  ScanFieldConfigPanel,
} from './studio/HandheldInspectors.tsx'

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

describe('Phase 6 in-Studio Android export & readiness', () => {
  it('validates readiness, builds CLI commands, and bakes a Mode B Android .zip in browser', async () => {
    const spec = buildHandheldPoReceivingStack(new Set())
    const pkg = defaultAndroidPackageForStack(spec)
    expect(pkg).toBe('org.e1pages.handheld_po_receiving')

    const config = {
      androidPackage: 'org.acme.receiving',
      defaultAisUrl: 'https://ais.acme.example',
      scannerPreset: 'zebra-datawedge' as const,
    }
    const readiness = inspectAndroidExportReadiness(spec, config)
    expect(readiness.ok).toBe(true)
    expect(readiness.normalizedAisUrl).toBe('https://ais.acme.example')

    const commands = buildAndroidExportCommands(spec, config)
    expect(commands.bakeCommand).toContain('--target=android')
    expect(commands.bakeCommand).toContain('--package=org.acme.receiving')
    expect(commands.bakeCommand).toContain('--scanner=zebra-datawedge')
    expect(commands.ejectCommand).toContain('pnpm stack:eject')

    const baked = await bakeAndroidProjectBrowserZip(spec, '1.4.0', config)
    expect(baked.filename).toBe('handheld-po-receiving-android-1.4.0.zip')
    // PKZIP local file header magic bytes: 0x50 0x4b 0x03 0x04
    expect(baked.bytes[0]).toBe(0x50)
    expect(baked.bytes[1]).toBe(0x4b)
    expect(baked.files).toContain('handheld-po-receiving/stack.json')
    expect(baked.files).toContain('handheld-po-receiving/app.json')
    expect(baked.files).toContain('handheld-po-receiving/eas.json')
  })

  it('blocks Android export for bad package IDs, HTTP URLs, or E1-only openE1App actions', () => {
    const spec = buildHandheldPoReceivingStack(new Set())
    const badPkg = inspectAndroidExportReadiness(spec, {
      androidPackage: 'BadPkg',
      defaultAisUrl: 'http://insecure.example.com',
      scannerPreset: 'keyboard-wedge',
    })
    expect(badPkg.ok).toBe(false)
    expect(badPkg.errors.some((e) => e.includes('reverse-DNS'))).toBe(true)
    expect(badPkg.errors.some((e) => /HTTPS/i.test(e))).toBe(true)

    const e1OnlySpec: StackSpec = {
      ...spec,
      cards: [
        {
          id: 'c1',
          title: 'E1 Only',
          blocks: [
            {
              kind: 'actions',
              id: 'a1',
              buttons: [
                {
                  id: 'b1',
                  label: 'Open E1',
                  actions: [{ type: 'openE1App', appId: 'P4312', formId: 'W4312A' }],
                },
              ],
            },
          ],
        },
      ],
    }
    const blocked = inspectAndroidExportReadiness(e1OnlySpec, {
      androidPackage: 'org.acme.ok',
      defaultAisUrl: '',
      scannerPreset: 'keyboard-wedge',
    })
    expect(blocked.ok).toBe(false)
    expect(blocked.errors.some((e) => e.includes('Open E1 App (P4312)'))).toBe(true)
  })
})

describe('Phase 6 Studio handheld visual inspectors & export modal', () => {
  let host: HTMLDivElement | undefined
  let root: ReturnType<typeof createRoot> | undefined

  afterEach(() => {
    root?.dispose()
    host?.remove()
    root = undefined
    host = undefined
  })

  it('edits scanRules, tests live barcodes, and configures quantity + mobileCardTemplate visually', () => {
    const spec = buildHandheldPoReceivingStack(new Set())
    const form = spec.cards[0]!.blocks[0]!
    const table = spec.cards[0]!.blocks[1]!
    if (form.kind !== 'form' || table.kind !== 'table') {
      throw new Error('Expected form and table blocks')
    }
    const scanField = form.fields[0]!
    const qtyField = form.fields[2]!
    const onFieldUpdate = vi.fn<(patch: Partial<Omit<FormFieldSpec, 'id'>>) => void>()
    const onTableUpdate = vi.fn<(patch: Partial<Extract<StackBlock, { kind: 'table' }>>) => void>()

    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    root.render(
      <div>
        <ScanFieldConfigPanel field={scanField} spec={spec} onUpdate={onFieldUpdate} />
        {renderQuantityFieldConfig(qtyField, spec, onFieldUpdate)}
        {renderMobileCardTemplateEditor(table, onTableUpdate)}
      </div>,
    )
    root.flush()

    // Live barcode tester inside ScanFieldConfigPanel classifies PO-9001
    const testerInput = host.querySelector<HTMLInputElement>(`#insp-scan-tester-${scanField.id}`)!
    testerInput.value = 'PO-9001'
    testerInput.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()
    expect(host.textContent).toContain('Purchase Order')
    expect(host.textContent).toContain('orderNumber = "9001"')

    // Clicking "Add rule" appends a new classification rule
    const addRuleBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Add rule'),
    )!
    addRuleBtn.click()
    expect(onFieldUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        scanRules: expect.arrayContaining([expect.objectContaining({ label: 'Location' })]),
      }),
    )

    // Clicking a detail column chip updates table.mobileCardTemplate.detailKeys
    const detailChip = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('+ Line'),
    )!
    detailChip.click()
    expect(onTableUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        mobileCardTemplate: expect.objectContaining({ detailKeys: ['F4311_LNID'] }),
      }),
    )
  })

  it('switches ExportHandoffModal to the Android Handheld tab and displays CLI + zip controls', () => {
    const spec = buildHandheldPoReceivingStack(new Set())
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    root.render(
      <ExportHandoffModal
        spec={spec}
        result={{
          kind: 'zip',
          filename: 'po-receiving.zip',
          byteLength: 4096,
          files: ['home.html', 'stack.js'],
          warnings: [],
        }}
        onRedownloadZip={() => {}}
        onDownloadJson={() => {}}
        onClose={() => {}}
      />,
    )
    root.flush()

    const androidTab = [...host.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find(
      (b) => b.textContent?.includes('Android Handheld'),
    )!
    androidTab.click()
    root.flush()

    expect(host.textContent).toContain('Android ready')
    expect(host.textContent).toContain('Download Android Project (.zip)')
    const cliBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Developer handoff (CLI)'),
    )!
    cliBtn.click()
    root.flush()
    expect(host.textContent).toContain('pnpm stack:bake')
    expect(host.textContent).toContain('pnpm stack:eject')
  })
})
