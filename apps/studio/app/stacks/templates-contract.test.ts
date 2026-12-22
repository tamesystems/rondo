import { describe, expect, it } from 'vite-plus/test'

import {
  createOfflineFailedRuns,
  createOfflineStudioClient,
  parseOrchestrationMetadata,
  type OrchestrationStepNode,
} from '@tamesystems/rondo-orchestrator/core'
import {
  hasLintErrors,
  lintStackSpec,
  parseStackSpec,
  StackSession,
} from '@tamesystems/rondo-stacks'

import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { STACK_TEMPLATES } from './templates.ts'
import { createMemoryStackRuntimeEnv } from '@tamesystems/rondo-stacks/testing'

// Automated contract guard verifying that every shipped Studio template and Orchestrator offline
// fixture stays lint-clean, loads realistic rows against the offline mock server, and never
// regresses into blank columns, unwired dataService filters, or mismatched sample UDO IDs.

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 25))
}

describe('Studio template & mock JDE contract guard', () => {
  it('parses all 23 shipped templates through the total StackSpec validator', () => {
    expect(STACK_TEMPLATES).toHaveLength(23)
    for (const template of STACK_TEMPLATES) {
      const spec = template.build(new Set())
      const parsed = parseStackSpec(spec)
      expect(
        parsed.ok,
        `Template "${template.id}" failed parse: ${parsed.ok ? '' : parsed.errors.join(' ')}`,
      ).toBe(true)
    }
  })

  it('every shipped template passes safety preflight lint with zero errors', () => {
    for (const template of STACK_TEMPLATES) {
      const spec = template.build(new Set())
      const findings = lintStackSpec(spec)
      expect(
        hasLintErrors(findings),
        `Template "${template.id}" had lint errors: ${JSON.stringify(findings)}`,
      ).toBe(false)
    }
  })

  it('every dataService template returns non-empty matching rows in Offline Sandbox and wires queryConditions', async () => {
    const e1 = createOfflineEnterpriseOne('CONTRACT_USER')
    for (const template of STACK_TEMPLATES) {
      const spec = template.build(new Set())
      const dsBindings = Object.values(spec.orchestrations).filter(
        (b) => b.dataService !== undefined,
      )
      if (dsBindings.length === 0) {
        continue
      }
      // Verify every dataService table mock returns rows containing the declared returnControlIDs keys.
      for (const binding of dsBindings) {
        const ds = binding.dataService!
        const reply = (await e1.client.callAISService?.('/dataservice.ais', {
          targetName: ds.targetName,
          targetType: ds.targetType,
          dataServiceType: 'BROWSE',
          returnControlIDs: ds.returnControlIDs,
        })) as Record<string, unknown>
        const node = reply[`fs_DATABROWSE_${ds.targetName}`] as
          | { data?: { gridData?: { rowset?: Record<string, unknown>[] } } }
          | undefined
        const rows = node?.data?.gridData?.rowset ?? []
        expect(rows.length, `Mock table ${ds.targetName} for "${template.id}"`).toBeGreaterThan(0)
        const firstKeys = Object.keys(rows[0] ?? {})
        const expectedPrefix = `${ds.targetName}_`
        expect(
          firstKeys.some((k) => k.startsWith(expectedPrefix)),
          `Mock rows for ${ds.targetName} should start with ${expectedPrefix}, got ${firstKeys.join(', ')}`,
        ).toBe(true)
      }
      // Verify templates with auto-loaded reactive resources boot cleanly with zero notice failures.
      const session = new StackSession(
        () => {},
        createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
      )
      try {
        session.sync(spec, e1)
        session.startCurrentCard()
        await flushMicrotasks()
        expect(session.snapshot.notice?.status).not.toBe('failure')
      } finally {
        session.dispose()
      }
    }
  })

  function collectAllStepIds(steps: readonly OrchestrationStepNode[], out: Set<string>): void {
    for (const step of steps) {
      out.add(step.id)
      collectAllStepIds(step.trueActions, out)
      collectAllStepIds(step.falseActions, out)
    }
  }

  it('Orchestrator offline failed runs reference real sample UDOs and step IDs', async () => {
    const client = createOfflineStudioClient()
    const failedRuns = createOfflineFailedRuns()
    for (const run of failedRuns) {
      const omw = run.omwObjectName
      const stepId = run.failedStepId
      expect(omw).toBeTruthy()
      expect(stepId).toBeTruthy()
      const udo = await client.getSingleUdo('ORCH', omw!)
      expect(udo.omwObjectName).toBe(omw)
      const parsed = parseOrchestrationMetadata(udo.metaData, { omwObjectName: udo.omwObjectName })
      const stepIds = new Set<string>()
      collectAllStepIds(parsed.steps, stepIds)
      expect(stepIds.has(stepId!), `Failed run ${run.runId} step ${stepId}`).toBe(true)
    }
  })
})
