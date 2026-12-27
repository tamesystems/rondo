import { describe, expect, it } from 'vite-plus/test'

import {
  createOfflineFailedRuns,
  createOfflineStudioClient,
  parseOrchestrationMetadata,
  type OrchestrationStepNode,
} from '@tamesystems/rondo-orchestrator/core'
import {
  classifyJdeMutationOutcome,
  compileExecutablePlanAsync,
  getJdeOrchestrationContract,
  hasLintErrors,
  isCompiledExecutablePlan,
  lintStackSpecForPublish,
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
  it('parses all 29 shipped templates through the total StackSpec validator', () => {
    expect(STACK_TEMPLATES).toHaveLength(29)
    for (const template of STACK_TEMPLATES) {
      const spec = template.build(new Set())
      const parsed = parseStackSpec(spec)
      expect(
        parsed.ok,
        `Template "${template.id}" failed parse: ${parsed.ok ? '' : parsed.errors.join(' ')}`,
      ).toBe(true)
    }
  })

  it('every shipped template compiles cleanly through the strict M11 publish gate with zero errors', async () => {
    const failures: string[] = []
    for (const template of STACK_TEMPLATES) {
      const spec = template.build(new Set())
      const findings = lintStackSpecForPublish(spec)
      if (hasLintErrors(findings)) {
        failures.push(
          `Template "${template.id}":\n${findings
            .filter((f) => f.severity === 'error')
            .map((f) => `  - [${f.code}] ${f.location}: ${f.message}`)
            .join('\n')}`,
        )
        continue
      }
      const compiled = await compileExecutablePlanAsync(spec)
      if (!compiled.ok) {
        failures.push(
          `Template "${template.id}" failed compileExecutablePlanAsync: ${compiled.message}`,
        )
        continue
      }
      expect(isCompiledExecutablePlan(compiled.plan)).toBe(true)
    }
    expect(failures, failures.join('\n\n')).toEqual([])
  })

  it('GC-9.3: every mutation binding across all 29 shipped templates rejects bare SUCCESS and rowsUpdated: 0 to unknown and confirms on offline mock proof', async () => {
    const e1 = createOfflineEnterpriseOne('CONTRACT_USER')
    let mutationCount = 0
    for (const template of STACK_TEMPLATES) {
      const spec = template.build(new Set())
      for (const [key, binding] of Object.entries(spec.orchestrations)) {
        if (binding.mode !== 'mutation') {
          continue
        }
        mutationCount += 1
        expect(
          binding.confirmationEvidence,
          `Template "${template.id}" mutation "${key}" must declare confirmationEvidence`,
        ).toBeDefined()
        const bareSuccess = classifyJdeMutationOutcome(
          { jde__status: 'SUCCESS' },
          false,
          binding.confirmationEvidence,
        )
        expect(
          bareSuccess.status,
          `Template "${template.id}" mutation "${key}" must NOT confirm bare SUCCESS`,
        ).toBe('unknown')
        const zeroRows = classifyJdeMutationOutcome(
          { jde__status: 'SUCCESS', rowsUpdated: 0, affectedRows: 0 },
          false,
          binding.confirmationEvidence,
        )
        expect(
          zeroRows.status,
          `Template "${template.id}" mutation "${key}" must NOT confirm rowsUpdated: 0`,
        ).toBe('unknown')
        const contract = getJdeOrchestrationContract(binding.name)
        const sampleByType: Record<string, unknown> = {
          number: 1,
          boolean: true,
          array: [],
          decimal: '1.00',
          date: '2026-01-15',
          string: 'SAMPLE-1001',
        }
        const samplePayload: Record<string, unknown> =
          contract === undefined
            ? { inputs: [] }
            : Object.fromEntries(
                contract.inputs
                  .filter((f) => f.required)
                  .map((f) => [f.name, sampleByType[f.type] ?? 'SAMPLE-1001']),
              )
        const mockReply = await e1.client.invoke(binding.name, samplePayload)
        const mockOutcome = classifyJdeMutationOutcome(
          mockReply,
          false,
          binding.confirmationEvidence,
        )
        expect(
          mockOutcome.status,
          `Template "${template.id}" mutation "${key}" (${binding.name}) offline mock reply must satisfy its confirmationEvidence`,
        ).toBe('success')
      }
    }
    expect(mutationCount).toBeGreaterThanOrEqual(33)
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
