import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vite-plus/test'

import {
  diffComponentToPatches,
  parseComponentDocument,
  type FormRequestDoc,
} from '@tamesystems/jde-orchestrator'
import { classifyStudioRoute } from '@tamesystems/jde-orchestrator/studio'

import { runOrchCli } from '../../../scripts/orch-cli.ts'
import {
  compileRecordedSessionToFormRequest,
  parseContractTestSuite,
  parseOrchestrationMetadata,
  recordFormInteraction,
  runContractTestSuiteFile,
  serializeContractTestSuite,
  serializeUdoToGitFiles,
  startFormRecorderSession,
  type StepKey,
} from './core.ts'

describe('Wave GC-7.3 L2 Orchestrator Authoring Parity', () => {
  it('strips recordedLabel off compiled Form Request wire JSON and patches', () => {
    let session = startFormRecorderSession({
      application: 'P4113',
      formName: 'P4113_W4113A',
      version: 'ZJDE0001',
    })
    session = recordFormInteraction(session, {
      command: 'DoAction',
      controlId: '15',
      label: 'Find',
    })
    session = recordFormInteraction(session, {
      command: 'SetControlValue',
      controlId: '28',
      label: 'Branch/Plant',
      rawValue: 'M30',
    })
    const base = parseComponentDocument(
      'form_request',
      { name: 'SREQ_P4113_Transfer', formActions: [] },
      'SREQ_P4113_Transfer',
    ) as FormRequestDoc
    const compiled = compileRecordedSessionToFormRequest(base, session)
    expect(compiled.actions.every((a) => !('recordedLabel' in a.extra))).toBe(true)
    expect(compiled.actions[0]?.title).toBe('Find')

    // Even if a legacy/hand-crafted FormRequestAction carries extra.recordedLabel, codec strips it.
    const tainted: FormRequestDoc = {
      ...compiled,
      actions: [
        {
          controlId: '15',
          command: 'DoAction',
          title: 'Find',
          extra: { recordedLabel: 'Find' },
        },
      ],
    }
    const patches = diffComponentToPatches(tainted)
    expect(JSON.stringify(patches)).not.toContain('recordedLabel')
  })

  it('classifies Studio ZIP export as read-only idempotent binary route', () => {
    const route = classifyStudioRoute('/jderest/studio/importexport/export/true', 'POST')
    expect(route).toMatchObject({
      path: '/jderest/studio/importexport/export/',
      kind: 'read',
      body: 'binary',
      idempotent: true,
      writeClientAllowed: true,
    })
  })

  it('serializes, parses, and executes pinned contract test suites headlessly via orch test CLI', async () => {
    const rawMeta = {
      name: 'ORCH_Demo_Transfer',
      shortDesc: 'Demo transfer',
      orchestrationInputs: [{ name: 'BranchPlant', type: 'String', required: true }],
      orchestrationSteps: [
        {
          sequence: 1,
          type: 'ServiceRequest',
          subType: 'FORM_REQUEST',
          udoName: 'SREQ_P4113',
          name: 'PostTransfer',
        },
      ],
    }
    const doc = parseOrchestrationMetadata(rawMeta, { omwObjectName: 'ORCH_DEMO_TRANSFER' })
    const suiteJson = serializeContractTestSuite(doc, [
      {
        id: 'happy',
        name: 'Valid transfer with pinned output',
        payload: { BranchPlant: '00030' },
        ruleOverrides: {},
        pinnedOutput: { DocumentNumber: '991204', status: 'OK' },
        assertions: [
          { kind: 'contractValid', expected: true },
          { kind: 'outputFieldPresent', field: 'DocumentNumber' },
          { kind: 'outputFieldEquals', field: 'DocumentNumber', expected: '991204' },
          { kind: 'outputSnapshot', expected: { DocumentNumber: '991204', status: 'OK' } },
        ],
      },
    ])
    const parsedSuite = parseContractTestSuite(suiteJson)
    const inMemReport = runContractTestSuiteFile(doc, parsedSuite, (step) => step.id as StepKey)
    expect(inMemReport.passed).toBe(true)

    // Execute headlessly via orch test CLI in a temp workspace
    const dir = mkdtempSync(join(tmpdir(), 'orch-cli-test-'))
    try {
      const gitFiles = serializeUdoToGitFiles('orchestration', {
        udoType: 'ORCH',
        omwObjectName: 'ORCH_DEMO_TRANSFER',
        name: 'ORCH_Demo_Transfer',
        description: 'Demo transfer',
        productCode: '55',
        lifecycle: 'shared',
        metaData: rawMeta,
        rawEnvelope: {},
      })
      for (const f of gitFiles) {
        const dest = join(dir, f.path)
        const parent = join(dest, '..')
        const { mkdirSync } = await import('node:fs')
        mkdirSync(parent, { recursive: true })
        writeFileSync(dest, f.content, 'utf8')
      }
      writeFileSync(join(dir, 'ORCH_DEMO_TRANSFER.contract.test.json'), suiteJson, 'utf8')

      const passCode = await runOrchCli(['test', `--dir=${dir}`, '--json'])
      expect(passCode).toBe(0)

      // Drift in pinned output fails CI with exit code 1.
      const drifting = suiteJson.replace('"991204"', '"000000"')
      writeFileSync(join(dir, 'ORCH_DEMO_TRANSFER.contract.test.json'), drifting, 'utf8')
      const failCode = await runOrchCli(['test', `--dir=${dir}`, '--json'])
      expect(failCode).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
