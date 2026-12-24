// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  applyStackPatch,
  buildStackCatalogPrompt,
  hasLintErrors,
  lintStackSpec,
  parseStackSpec,
  type StackPatch,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

import { handleMcpRequest } from '../../../../scripts/stacks-mcp.ts'
import { renderPhase20PrimitivesEditor } from './studio/Phase20Inspectors.tsx'
import { BLOCK_CATALOG } from './studio/block-catalog.ts'
import { createStarterBlock } from './studio/studio-helpers.ts'
import { STACK_TEMPLATES } from './templates.ts'

// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

function mustApplyPatch(spec: StackSpec, patch: StackPatch): StackSpec {
  const res = applyStackPatch(spec, patch)
  expect(res.ok, res.ok ? '' : res.errors.join('; ')).toBe(true)
  if (!res.ok) {
    throw new Error(res.errors.join('; '))
  }
  return res.spec
}

describe('Phase 20 Studio parity, patches, MCP, and all 8 Lighthouse BA templates', () => {
  it('validates all 8 JDE workbenches Lighthouse templates with zero schema or lint errors', () => {
    const baTemplates = STACK_TEMPLATES.filter((t) => t.category === 'JDE workbenches')
    expect(baTemplates.length).toBe(8)

    for (const template of baTemplates) {
      const spec = template.build(new Set())
      const parsed = parseStackSpec(spec)
      expect(parsed.ok, `${template.id} parse failed`).toBe(true)
      const findings = lintStackSpec(spec)
      expect(
        hasLintErrors(findings),
        `${template.id} lint errors: ${JSON.stringify(findings)}`,
      ).toBe(false)
    }
  })

  it('applies and removes all Phase 20 StackPatch ops cleanly', () => {
    const base = STACK_TEMPLATES.find((t) => t.id === 'ba-ap-voucher-exceptions')!.build(new Set())

    const s1 = mustApplyPatch(base, {
      op: 'setResource',
      key: 'vendorHistory',
      resource: { binding: 'loadVoucherNotes', params: { BranchPlant: '00030' } },
    })
    expect(s1.resources!.vendorHistory!.binding).toBe('loadVoucherNotes')

    const s2 = mustApplyPatch(s1, {
      op: 'setSignal',
      key: 'liveDoc',
      signal: { label: 'Live Doc', source: 'cafeone', key: 'F0411_DOC' },
    })
    expect(s2.signals!.liveDoc!.source).toBe('cafeone')

    const s3 = mustApplyPatch(s2, {
      op: 'setTransaction',
      key: 'auditTx',
      transaction: {
        label: 'Audit Tx',
        steps: [
          {
            id: 's1',
            label: 'Decide',
            kind: 'orchestration',
            binding: 'decideVoucher',
            inputs: {},
          },
        ],
      },
    })
    expect(s3.transactions!.auditTx!.steps).toHaveLength(1)

    const s4 = mustApplyPatch(s3, {
      op: 'setApprovalPolicy',
      key: 'extraPolicy',
      policy: {
        label: 'Extra Policy',
        amountExpr: { $state: 'amount' },
        tiers: [{ id: 't1', label: 'Lead', role: 'AP_LEAD' }],
        approveBinding: 'decideVoucher',
        approveInputs: {},
      },
    })
    expect(s4.approvals!.extraPolicy!.label).toBe('Extra Policy')

    const s5 = mustApplyPatch(s4, { op: 'removeResource', key: 'vendorHistory' })
    const s6 = mustApplyPatch(s5, { op: 'removeSignal', key: 'liveDoc' })
    const s7 = mustApplyPatch(s6, { op: 'removeTransaction', key: 'auditTx' })
    const s8 = mustApplyPatch(s7, { op: 'removeApprovalPolicy', key: 'extraPolicy' })
    expect(s8.resources!.vendorHistory).toBeUndefined()
    expect(s8.signals!.liveDoc).toBeUndefined()
    expect(s8.transactions).toBeUndefined()
    expect(s8.approvals!.extraPolicy).toBeUndefined()
  })

  it('documents Phase 20 primitives in catalog prompt and exports JDE workflow via MCP', () => {
    const prompt = buildStackCatalogPrompt()
    expect(prompt).toContain('resources?:')
    expect(prompt).toContain('signals?:')
    expect(prompt).toContain('transactions?:')
    expect(prompt).toContain('approvals?:')
    expect(prompt).toContain('anyone?')
    expect(prompt).toContain('each tier needs a role or explicit anyone: true')
    expect(prompt).toContain('decisionBar:')
    expect(prompt).toContain('runTransaction')
    expect(prompt).toContain('setApprovalPolicy')

    const voucherSpec = STACK_TEMPLATES.find((t) => t.id === 'ba-ap-voucher-exceptions')!.build(
      new Set(),
    )
    const mcpReply = handleMcpRequest({
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: {
        name: 'stacks_export_approval_workflow',
        arguments: { spec: voucherSpec, policyId: 'voucherApproval' },
      },
    })
    expect(mcpReply).toBeDefined()
    const payload = mcpReply!.result as { content: { text: string }[] }
    const parsed = JSON.parse(payload.content[0]!.text) as {
      jdeWorkflowName: string
      tiers: unknown[]
    }
    expect(parsed.jdeWorkflowName).toBe('WF_VOUCHERAPPRO')
    expect(parsed.tiers).toHaveLength(3)
  })

  it('renders Phase20Inspectors in Studio and exports JDE Workflow blueprint JSON on click', () => {
    expect(BLOCK_CATALOG.decisionBar.picker).toBe(true)
    const starterDecision = createStarterBlock('decisionBar', [], { policyId: 'voucherApproval' })
    expect(starterDecision.kind).toBe('decisionBar')

    const voucherSpec = STACK_TEMPLATES.find((t) => t.id === 'ba-ap-voucher-exceptions')!.build(
      new Set(),
    )
    const patches: StackPatch[] = []
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const onPatch = vi.fn((p: StackPatch) => patches.push(p))
    root.render(renderPhase20PrimitivesEditor(voucherSpec, onPatch))
    root.flush()

    expect(host.querySelector('[data-phase20-editor="resources"]')).not.toBeNull()
    expect(host.querySelector('[data-phase20-editor="signals"]')).not.toBeNull()
    expect(host.querySelector('[data-phase20-editor="transactions"]')).not.toBeNull()
    expect(host.querySelector('[data-phase20-editor="approvals"]')).not.toBeNull()

    const exportBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Export JDE Workflow'),
    )
    expect(exportBtn).toBeDefined()
    exportBtn!.click()
    root.flush()

    const pre = host.querySelector('[data-testid="jde-workflow-blueprint-voucherApproval"]')
    expect(pre?.textContent).toContain('WF_VOUCHERAPPRO')

    root.dispose()
    host.remove()
  })

  it('edits the explicit anyone marker on an approval tier in Studio', () => {
    const voucherSpec = STACK_TEMPLATES.find((t) => t.id === 'ba-ap-voucher-exceptions')!.build(
      new Set(),
    )
    const patches: StackPatch[] = []
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    root.render(renderPhase20PrimitivesEditor(voucherSpec, (patch) => patches.push(patch)))
    root.flush()
    const toggle = host.querySelector<HTMLButtonElement>('#p20-tier-voucherApproval-0-anyone')
    expect(toggle).not.toBeNull()
    expect(toggle?.getAttribute('aria-checked')).toBe('false')
    toggle?.click()
    root.flush()
    const patch = patches.at(-1)
    expect(patch?.op).toBe('setApprovalPolicy')
    if (patch?.op === 'setApprovalPolicy') {
      expect(patch.key).toBe('voucherApproval')
      expect(patch.policy.tiers[0]?.anyone).toBe(true)
      expect(patch.policy.tiers[0]?.role).toBe('AP_ANALYST')
    }
    root.dispose()
    host.remove()
  })
})
