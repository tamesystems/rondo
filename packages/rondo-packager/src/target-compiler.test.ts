import { describe, expect, it } from 'vite-plus/test'

import { findNativePerspectiveUnsupportedReasons } from './ignition-project.ts'
import { compileTarget, compileTargetZip, type CompileTargetSpecLike } from './target-compiler.ts'

function makeBaseSpec(overrides?: Partial<CompileTargetSpecLike>): CompileTargetSpecLike {
  return {
    version: 1,
    meta: { id: 'wo-complete', title: 'Work Order Completion' },
    orchestrations: {
      completeWo: { name: 'ORCH_WO_COMPLETE', mode: 'mutation' },
    },
    tags: {
      scaleWeight: {
        label: 'Scale Weight',
        defaultPath: '[default]Line1/ScaleWeight',
        mode: 'read',
        requireGoodQuality: true,
      },
    },
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          { kind: 'banner', id: 'b1', title: 'Line 1' },
          {
            kind: 'form',
            id: 'f1',
            fields: [{ id: 'qty', kind: 'quantity', label: 'Qty Completed' }],
            actions: [
              {
                id: 'submit',
                label: 'Confirm Completion',
                variant: 'primary',
                actions: [{ type: 'callOrchestration', binding: 'completeWo', inputs: {} }],
              },
            ],
          },
        ],
      },
    ],
    ...overrides,
  }
}

describe('Wave F.1: isomorphic compileTarget & fail-closed --native-perspective-only', () => {
  it('refuses progress in native-only Perspective instead of dropping the count', () => {
    const block = { kind: 'progress', id: 'pick', label: 'Picking', value: 12, max: 40 }
    const spec = makeBaseSpec({ cards: [{ id: 'main', title: 'Main', blocks: [block] }] })
    expect(() =>
      compileTarget(spec, 'ignition', {
        version: '0.3.0',
        ignition: { nativePerspectiveOnly: true },
      }),
    ).toThrow(/unsupported native Perspective blocks: progress/)
  })

  it('compiles android, ignition, and validated e1 classic page bundles isomorphically', async () => {
    const spec = makeBaseSpec()

    const androidBundle = compileTarget(spec, 'android', { version: '0.3.0' })
    expect(androidBundle.target).toBe('android')
    expect(androidBundle.files.some((f) => f.path === 'src/App.tsx')).toBe(true)
    expect(androidBundle.files.some((f) => f.path === 'src/storage.ts')).toBe(true)

    const ignZip = await compileTargetZip(spec, 'ignition', { version: '0.3.0' })
    expect(ignZip.target).toBe('ignition')
    expect(ignZip.bytes.byteLength).toBeGreaterThan(200)
    expect(ignZip.files.some((f) => f.path === 'project.json')).toBe(true)

    const e1Bundle = compileTarget(spec, 'e1', {
      version: '0.3.0',
      classicPageFiles: [
        { path: 'home.html', content: '<!doctype html><title>WO</title>' },
        { path: 'assets/app.js', content: 'console.log("ok")' },
      ],
    })
    expect(e1Bundle.filename).toBe('wo-complete-classic-page-0.3.0.zip')
    expect(e1Bundle.files).toHaveLength(2)

    // Classic Page fails closed on missing home.html or forbidden extension
    expect(() =>
      compileTarget(spec, 'e1', {
        version: '0.3.0',
        classicPageFiles: [{ path: 'assets/app.js', content: '' }],
      }),
    ).toThrow(/home\.html/i)
  })

  it('wires real Jython invoke_safe_mutation calls in --native-perspective-only and fails closed on unsupported features', () => {
    const tier1Spec = makeBaseSpec()
    expect(findNativePerspectiveUnsupportedReasons(tier1Spec)).toEqual([])
    const nativeBundle = compileTarget(tier1Spec, 'ignition', {
      version: '0.3.0',
      ignition: { nativePerspectiveOnly: true },
    })
    const viewFile = nativeBundle.files.find((f) => f.path.endsWith('/view.json'))
    expect(typeof viewFile?.content).toBe('string')
    expect(String(viewFile?.content)).toContain('e1_stacks.safety.invoke_safe_mutation')
    expect(String(viewFile?.content)).toContain('ORCH_WO_COMPLETE')
    expect(String(viewFile?.content)).toContain('[default]Line1/ScaleWeight')

    // Multi-card + transactions + unsupported block fail closed instead of emitting broken views
    const unsupportedSpec = makeBaseSpec({
      transactions: { saga1: { label: 'Saga', steps: [] } },
      cards: [
        { id: 'c1', title: 'Card 1', blocks: [{ kind: 'decisionBar', id: 'd1', policyId: 'p1' }] },
        { id: 'c2', title: 'Card 2', blocks: [] },
      ],
    })
    const reasons = findNativePerspectiveUnsupportedReasons(unsupportedSpec)
    expect(reasons.length).toBeGreaterThanOrEqual(3)
    expect(() =>
      compileTarget(unsupportedSpec, 'ignition', {
        version: '0.3.0',
        ignition: { nativePerspectiveOnly: true },
      }),
    ).toThrow(/--native-perspective-only/i)
  })
})
