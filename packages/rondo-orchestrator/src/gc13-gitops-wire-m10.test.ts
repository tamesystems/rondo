import { computeSourceFingerprint, parseOrchestrationMetadata } from '@tamesystems/jde-orchestrator'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  absorbLiveStudioEdits,
  applyThreeWayGitOpsPlan,
  auditWireEvidenceRegistry,
  compileRecordedSessionToFormRequest,
  DEFAULT_WIRE_EVIDENCE_REGISTRY,
  isWirePathEditable,
  ORACLE_ONLY_OMW_ACTIONS,
  planThreeWayGitOpsMerge,
  probeStudioCapabilities,
  runContractSuiteWithProfile,
  type FormRequestDoc,
  type FormRecorderSession,
  type GitOpsApplyJournal,
} from './core.ts'

describe('GC-13.1: Tools-versioned wire evidence registry & Studio capability probes', () => {
  it('GC-13.1: audits every unlocked wire path and fails closed on unknown or unsupported Tools versions', () => {
    expect(auditWireEvidenceRegistry(DEFAULT_WIRE_EVIDENCE_REGISTRY)).toEqual([])

    // Verified path at supported Tools version -> editable
    const ok = isWirePathEditable('orchestration', 'variableTypes', '9.2.26.2')
    expect(ok.editable).toBe(true)

    // Unknown or missing Tools version -> fail closed read-only
    const unknownVer = isWirePathEditable('orchestration', 'variableTypes', 'unknown')
    expect(unknownVer.editable).toBe(false)
    if (!unknownVer.editable) {
      expect(unknownVer.reason).toBe('unknown-tools-version')
    }

    // Older Tools version below minToolsVersion -> fail closed read-only
    const olderVer = isWirePathEditable('orchestration', 'variableTypes', '9.2.7.2')
    expect(olderVer.editable).toBe(false)
    if (!olderVer.editable) {
      expect(olderVer.reason).toBe('unsupported-tools-version')
    }

    // Uncaptured family/path -> fail closed read-only (honestly locked until live capture exists)
    const unverifiedPath = isWirePathEditable('workflow', 'workflowTasks', '9.2.26.2')
    expect(unverifiedPath.editable).toBe(false)
    if (!unverifiedPath.editable) {
      expect(unverifiedPath.reason).toBe('unverified-wire-path')
    }

    const badAudit = auditWireEvidenceRegistry([
      {
        componentId: 'rule',
        path: 'badField',
        minToolsVersion: '9.2.26.2',
        probeReceiptSha256: 'not-a-sha',
        negativeControlTested: false,
        fixturePath: '',
      },
    ])
    expect(badAudit.length).toBeGreaterThanOrEqual(3)
  })

  it('GC-13.1: probes Studio capabilities and labels Oracle-only OMW actions explicitly', async () => {
    const cap = await probeStudioCapabilities({
      getStudioVersion: async () => ({ version: '9.2.26.2' }),
      getActionSecurity: async (udoType) => ({
        udoType,
        objectTypeEnabled: true,
        createAuthority: true,
        reserveAuthority: true,
        publishAuthority: false,
      }),
    })
    expect(cap.toolsVersion).toBe('9.2.26.2')
    expect(cap.toolsVersionKnown).toBe(true)
    expect(cap.debuggerSupported).toBe(true)
    expect(cap.omwCreateAuthority).toBe(true)
    expect(cap.omwPublishAuthority).toBe(false)
    expect(cap.oracleOnlyActions).toEqual([...ORACLE_ONLY_OMW_ACTIONS])
  })
})

describe('GC-13.2: 3-way GitOps merge/absorb/apply & 4-profile Contract CI', () => {
  it('GC-13.2: auto-merges non-overlapping Git & Studio edits, blocks conflicts, supports --absorb, and aborts STALE_PLAN / non-DV writes', async () => {
    const base = {
      name: 'ORCH_PO',
      description: 'Base description',
      orchestrationSteps: [
        { omwObjectName: 'SREQ_1', label: 'Step 1' },
        { omwObjectName: 'SREQ_2', label: 'Step 2' },
      ],
    }
    // Git updates description + adds SREQ_3; live Studio updates SREQ_2 label (non-overlapping!)
    const desired = {
      name: 'ORCH_PO',
      description: 'Updated in Git',
      orchestrationSteps: [
        { omwObjectName: 'SREQ_1', label: 'Step 1' },
        { omwObjectName: 'SREQ_2', label: 'Step 2' },
        { omwObjectName: 'SREQ_3', label: 'Added in Git' },
      ],
    }
    const live = {
      name: 'ORCH_PO',
      description: 'Base description',
      orchestrationSteps: [
        { omwObjectName: 'SREQ_1', label: 'Step 1' },
        { omwObjectName: 'SREQ_2', label: 'Renamed in Studio' },
      ],
    }

    const cleanPlan = planThreeWayGitOpsMerge({ base, desired, live })
    expect(cleanPlan.status).toBe('clean')
    expect(cleanPlan.conflicts).toEqual([])
    expect(cleanPlan.merged['description']).toBe('Updated in Git')
    const mergedSteps = cleanPlan.merged['orchestrationSteps'] as readonly Record<string, unknown>[]
    expect(mergedSteps.find((s) => s['omwObjectName'] === 'SREQ_2')?.['label']).toBe(
      'Renamed in Studio',
    )
    expect(mergedSteps.find((s) => s['omwObjectName'] === 'SREQ_3')?.['label']).toBe('Added in Git')

    // Same-field conflict blocks cleanly before apply
    const conflictPlan = planThreeWayGitOpsMerge({
      base,
      desired: { ...base, description: 'Git edit' },
      live: { ...base, description: 'Studio edit' },
    })
    expect(conflictPlan.status).toBe('conflict')
    expect(conflictPlan.conflicts).toHaveLength(1)
    expect(conflictPlan.conflicts[0]?.path).toBe('description')

    const absorbed = absorbLiveStudioEdits(conflictPlan, { ...base, description: 'Studio edit' })
    expect(absorbed.nextDesired['description']).toBe('Studio edit')

    const journalEvents: string[] = []
    const journal: GitOpsApplyJournal = {
      recordPending: async () => {
        journalEvents.push('pending')
      },
      recordSettled: async ({ outcome }) => {
        journalEvents.push(outcome)
      },
    }
    const writeSpy = vi.fn(async () => undefined)

    // Non-DV environment blocked with zero writes
    const prodBlocked = await applyThreeWayGitOpsPlan({
      planId: 'p-prod',
      plan: cleanPlan,
      environment: 'JPD920',
      currentLiveFingerprint: cleanPlan.liveFingerprint,
      write: writeSpy,
      journal,
    })
    expect(prodBlocked.ok).toBe(false)
    if (!prodBlocked.ok) {
      expect(prodBlocked.code).toBe('ENVIRONMENT_BLOCKED')
    }

    // Stale live fingerprint aborts with STALE_PLAN and zero writes
    const staleBlocked = await applyThreeWayGitOpsPlan({
      planId: 'p-stale',
      plan: cleanPlan,
      environment: 'JDV920',
      currentLiveFingerprint: 'different-fingerprint',
      write: writeSpy,
      journal,
    })
    expect(staleBlocked.ok).toBe(false)
    if (!staleBlocked.ok) {
      expect(staleBlocked.code).toBe('STALE_PLAN')
    }
    expect(writeSpy).not.toHaveBeenCalled()

    // Clean DV apply with matching fingerprint succeeds and journals pending -> confirmed
    const applied = await applyThreeWayGitOpsPlan({
      planId: 'p-ok',
      plan: cleanPlan,
      environment: 'JDV920',
      currentLiveFingerprint: cleanPlan.liveFingerprint,
      write: writeSpy,
      journal,
    })
    expect(applied.ok).toBe(true)
    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(journalEvents).toEqual(['pending', 'confirmed'])
  })

  it('GC-13.2: enforces all 4 contract CI profiles (dry-run non-empty assertions, fixture freshness, live-read mustReadOnly, live-write DV+journal+ticket)', () => {
    const rawMeta = {
      name: 'ORCH_TEST_CONTRACT',
      orchestrationInputs: [{ name: 'OrderNumber', type: 'String' }],
      orchestrationSteps: [],
    }
    const doc = parseOrchestrationMetadata(rawMeta, {
      omwObjectName: 'ORCH_TEST_CONTRACT',
      name: 'ORCH_TEST_CONTRACT',
    })
    const fp = computeSourceFingerprint(doc.rawSnapshot)

    // dry-run cannot pass when all assertions are skipped (e.g. outcomeStatus without pinnedOutput)
    const allSkippedDryRun = runContractSuiteWithProfile({
      profile: 'dry-run',
      doc,
      suite: {
        version: 1,
        cases: [
          {
            id: 'c1',
            name: 'Live-only assertion in dry-run',
            payload: { OrderNumber: '100' },
            ruleOverrides: {},
            assertions: [{ kind: 'outcomeStatus', expected: 'success' }],
          },
        ],
      },
    })
    expect(allSkippedDryRun.passed).toBe(false)
    expect(allSkippedDryRun.blockedReason).toContain('zero executed assertions')

    // fixture profile rejects missing pinnedOutput and stale fingerprint
    const missingFixture = runContractSuiteWithProfile({
      profile: 'fixture',
      doc,
      suite: {
        version: 1,
        cases: [
          {
            id: 'c1',
            name: 'No fixture',
            payload: { OrderNumber: '100' },
            ruleOverrides: {},
            assertions: [{ kind: 'contractValid', expected: true }],
          },
        ],
      },
    })
    expect(missingFixture.passed).toBe(false)
    expect(missingFixture.blockedReason).toContain('missing pinnedOutput')

    const staleFixture = runContractSuiteWithProfile({
      profile: 'fixture',
      doc,
      fixtureFingerprint: 'stale-sha',
      suite: {
        version: 1,
        cases: [
          {
            id: 'c1',
            name: 'Stale fixture',
            payload: { OrderNumber: '100' },
            ruleOverrides: {},
            pinnedOutput: { ok: true },
            assertions: [{ kind: 'outputFieldEquals', field: 'ok', expected: true }],
          },
        ],
      },
    })
    expect(staleFixture.passed).toBe(false)
    expect(staleFixture.blockedReason).toContain('stale')

    const freshFixture = runContractSuiteWithProfile({
      profile: 'fixture',
      doc,
      fixtureFingerprint: fp,
      suite: {
        version: 1,
        cases: [
          {
            id: 'c1',
            name: 'Fresh fixture',
            payload: { OrderNumber: '100' },
            ruleOverrides: {},
            pinnedOutput: { ok: true },
            assertions: [{ kind: 'outputFieldEquals', field: 'ok', expected: true }],
          },
        ],
      },
    })
    expect(freshFixture.passed).toBe(true)

    // live-read blocks when mustReadOnly !== true
    const blockedLiveRead = runContractSuiteWithProfile({
      profile: 'live-read',
      doc,
      mustReadOnly: false,
      suite: { version: 1, cases: [] },
    })
    expect(blockedLiveRead.passed).toBe(false)

    // live-write blocks non-DV or missing journal/ticket
    const blockedLiveWrite = runContractSuiteWithProfile({
      profile: 'live-write',
      doc,
      environment: 'JPD920',
      hasDurableJournal: true,
      ticketId: 'T-1',
      suite: { version: 1, cases: [] },
    })
    expect(blockedLiveWrite.passed).toBe(false)
  })
})

describe('GC-13.3: FormRecorder Quotient Lens lossless delta put(view, concrete) (E3)', () => {
  it('GC-13.3: preserves unknown wire extra fields on matched actions across FormRecorder compile', () => {
    const baseDoc: FormRequestDoc = {
      kind: 'form_request',
      name: 'Update Order',
      description: '',
      application: 'P4210',
      formName: 'P4210_W4210A',
      version: 'ZJDE0001',
      returnControlIDs: '1[19]',
      sourceFingerprint: 'fp-1',
      actions: [
        {
          controlId: '18',
          command: 'SetControlValue',
          value: '100',
          title: 'Order Number',
          extra: { customOracleWireFlag: true, opaqueGridMeta: { seq: 42 } },
        },
      ],
      rawSnapshot: {},
    }

    const session: FormRecorderSession = {
      status: 'recording',
      generation: 1,
      revision: 2,
      returnControlIds: ['1[19]'],
      actions: [
        {
          id: 'act-1',
          controlId: '18',
          command: 'SetControlValue',
          label: 'Order Number',
          rawValue: '200',
          parameterized: true,
          paramName: 'OrderNumber',
        },
      ],
    }

    const compiled = compileRecordedSessionToFormRequest(baseDoc, session)
    expect(compiled.actions).toHaveLength(1)
    expect(compiled.actions[0]?.value).toBe('${OrderNumber}')
    expect(compiled.actions[0]?.extra).toEqual({
      customOracleWireFlag: true,
      opaqueGridMeta: { seq: 42 },
    })
  })
})
