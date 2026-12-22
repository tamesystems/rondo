// @vitest-environment happy-dom
import { density } from '@tamesystems/rondo-ui'
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { renderEndInspectorSections } from './end-inspector.tsx'
import { parseOrchestrationMetadata } from './graph-ir.ts'
import { evaluateLifecyclePermissionMatrix } from './lifecycle-permissions.ts'
import {
  DEFAULT_INSPECTOR_OPEN_SECTIONS,
  renderComponentInspector,
  renderContractTesterTab,
  renderDiffAndSourceTab,
} from './OrchestratorPanels.tsx'
import { analyzeOrchestrationGraph } from './stately-graph.ts'

const rules: string[] = []
CSSStyleSheet.prototype.insertRule = (rule) => rules.push(rule) - 1
function styles(el: Element) {
  return rules
    .filter((rule) => Array.from(el.classList).some((name) => rule.includes('.' + name)))
    .join('')
}
let root: ReturnType<typeof createRoot>
function mount(node: RemixNode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  root.render(node)
  root.flush()
  return host
}
afterEach(() => {
  root?.dispose()
  document.body.replaceChildren()
})
const doc = parseOrchestrationMetadata(
  {
    jobQueue: 'QBATCH',
    inputTypes: [
      { name: 'Branch', type: 'String', required: true },
      { name: 'Quantity', type: 'Numeric', required: true },
    ],
    inputsToOutputMappings: [{ id: 'Branch', name: 'BranchOut', type: 'String' }],
  },
  { omwObjectName: 'ORCH_Test' },
)

it('labels the verified authority badges with Your permissions', () => {
  const identity = {
    family: 'orchestration',
    udoType: 'ORCH',
    lifecycle: 'reserved',
    omwObjectName: 'ORCH_Test',
    name: 'Test',
    description: '',
    productCode: '41',
    baseFingerprint: '',
    serverFingerprint: '',
  } as const
  const access = {
    securityState: 'ready',
    security: {
      udoType: 'ORCH',
      objectTypeEnabled: true,
      createAuthority: true,
      reserveAuthority: true,
      publishAuthority: false,
    },
  } as const
  const host = mount(
    renderComponentInspector({
      ...access,
      identity,
      rawSnapshot: {},
      filterField: null,
      openSections: DEFAULT_INSPECTOR_OPEN_SECTIONS,
      onToggleSection: vi.fn(),
      onClearFilter: vi.fn(),
      permissions: evaluateLifecyclePermissionMatrix({
        ...access,
        ...identity,
        isEmptyDocument: false,
        hasConflict: false,
        environmentAllowsWrite: true,
        editable: true,
      }),
    }),
  )
  expect(host.textContent).toContain('Create')
  const caption = Array.from(host.querySelectorAll('*')).find(
    (el) => el.textContent === 'Your permissions',
  )
  expect(caption?.nextElementSibling?.textContent).toMatch(/Create.*Reserve.*Publish/)
})

it('omits Text but keeps Number and required hints in guided inputs', () => {
  const host = mount(
    renderContractTesterTab({
      doc,
      analysis: analyzeOrchestrationGraph(doc),
      payloadText: '{}',
      inputMode: 'form',
      ruleOverrides: {},
      ruleKeyOf: vi.fn(),
      dryRunOutOfDate: false,
      liveBusy: false,
      canRunLive: false,
      onPayloadChange: vi.fn(),
      onResetPayload: vi.fn(),
      onToggleRuleOverride: vi.fn(),
      onRunDryRun: vi.fn(),
      onRunLive: vi.fn(),
    }),
  )
  expect(host.textContent).toContain('Number, required')
  expect(host.textContent).not.toContain('Text, required')
  expect(host.textContent).toMatch(/Branch\s*\*\s*required/)
})

it('shows the saved wire path and JSON independently of the source preview', () => {
  const host = mount(
    renderDiffAndSourceTab({
      doc,
      metadataOverride: {},
      diffs: [],
      lintIssues: [],
      sourceFormat: 'metadata',
      onChangeSourceFormat: vi.fn(),
    }),
  )
  expect(host.textContent).toContain('Kept as saved')
  expect(
    Array.from(host.querySelectorAll('code')).find((el) => el.textContent === 'jobQueue')
      ?.nextElementSibling?.textContent,
  ).toBe('"QBATCH"')
})

it('lets the inspector scroll Outputs vertically and aligns leaf rows', () => {
  const host = mount(
    renderEndInspectorSections({
      doc,
      readOnly: false,
      onEndOutputFilterChange: vi.fn(),
      onToggleExampleResponse: vi.fn(),
      onExpandedEndGridChange: vi.fn(),
      onPatchWire: vi.fn(),
    })[0].body,
  )
  const leaf = host.querySelector('[aria-label="Return Branch"]')
  expect(leaf).not.toBeNull()
  const tree = leaf?.closest('[data-outputs-tree="true"]')
  expect(tree).toBeTruthy()
  expect(styles(tree!)).toMatch(/overflow-x:\s*auto/)
  expect(styles(tree!)).not.toMatch(/max-height|overflow-y:\s*(auto|scroll)/)
  const row = leaf!.closest('div')!
  expect(styles(row)).toContain(density.rowHeight)
  expect(styles(row)).toMatch(/padding-inline:\s*4px/)
  expect(styles(row)).toMatch(/padding-block:\s*0/)
})

it('honors supplied details including nested JSON and an explicit empty list', () => {
  const props = {
    doc,
    metadataOverride: {},
    diffs: [],
    lintIssues: [],
    sourceFormat: 'metadata',
    onChangeSourceFormat: vi.fn(),
  } as const
  const value = { items: ['A', 'B'] }
  const host = mount(
    renderDiffAndSourceTab({
      ...props,
      keptAsSavedEntries: [
        { path: 'steps[0].settings', key: 'settings', reason: 'unmodeled', value },
      ],
    }),
  )
  expect(host.textContent).toContain('steps[0].settings')
  expect(host.textContent).toContain(JSON.stringify(value, null, 2))
  expect(host.textContent).not.toContain('QBATCH')
  root.render(renderDiffAndSourceTab({ ...props, keptAsSavedEntries: [] }))
  root.flush()
  expect(host.textContent).not.toContain('Kept as saved')
})
