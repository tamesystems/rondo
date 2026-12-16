import { describe, expect, it } from 'vite-plus/test'

import {
  buildOrchestratorGitBundle,
  buildScopedDraftStorageKey,
  commitTicketedStepInspectorEdit,
  createDraftHistory,
  createOfflineStudioClient,
  createStudioReadClient,
  deleteScopedDraft,
  diffOrchestrationToPatches,
  hydrateScopedPatchDraft,
  insertStepInDoc,
  isAllowedStudioReadPath,
  loadScopedDraft,
  moveStepInDoc,
  openWorkbenchDoc,
  parseComponentDocument,
  parseOrchestrationMetadata,
  pushDraftRevision,
  redoDraft,
  removeOrchestrationInput,
  removeStepFromDoc,
  saveScopedDraft,
  serializeComponentDocument,
  stepNodeKeyMap,
  undoDraft,
  upsertOrchestrationInput,
  viewOrchestrationDraft,
  type DraftScope,
  type KeyValueStore,
  type OrchestrationWorkbenchDoc,
  type StepKey,
  type StudioComponentId,
  type WorkbenchAsyncTicket,
  type WorkbenchEditContext,
} from './core.ts'

function createMemoryStore(): KeyValueStore {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, val) => {
      map.set(key, val)
    },
    removeItem: (key) => {
      map.delete(key)
    },
  }
}

describe('Orchestrator Studio Phase O-2: codecs, round-trip corpus, draft history & schema assistants', () => {
  it('round-trips all 7 component codec families losslessly without dropping undocumented Oracle fields', () => {
    const corpus: readonly {
      readonly componentId: StudioComponentId
      readonly meta: Record<string, unknown>
    }[] = [
      {
        componentId: 'form_request',
        meta: {
          name: 'SREQ_P4113',
          application: 'P4113',
          formName: 'P4113_W4113A',
          version: 'ZJDE0001',
          oracleInternalFormFlag: 'KEEP_FORM',
          formActions: [
            { controlID: '1[20]', command: 'SetControlValue', value: '${Branch}', hiddenProp: 7 },
          ],
        },
      },
      {
        componentId: 'data_request',
        meta: {
          name: 'SREQ_F41021',
          targetName: 'F41021',
          targetType: 'table',
          actionType: 'select',
          oracleQueryHint: { indexId: 2 },
          filters: [{ column: 'F41021.MCU', operator: 'EQUAL', value: 'M30', filterGuid: 'g1' }],
          returnFields: [{ column: 'F41021.PQOH', alias: 'OnHand', ddAlias: 'PQOH' }],
        },
      },
      {
        componentId: 'rule',
        meta: {
          name: 'RULE_LotCheck',
          matchType: 'matchAll',
          oracleRuleVersion: '9.2.26.2',
          conditions: [{ left: 'Qty', operator: '>', right: '0', condUid: 'c1' }],
        },
      },
      {
        componentId: 'custom_request',
        meta: {
          name: 'SREQ_GroovyClean',
          scriptType: 'groovy',
          scriptBody: 'return [ok: true]',
          oracleSandboxPolicy: 'strict',
        },
      },
      {
        componentId: 'connector',
        meta: {
          name: 'SREQ_RestHook',
          connectorType: 'rest',
          connectionName: 'CONN_Print',
          httpMethod: 'POST',
          endpointPath: '/labels',
          oracleTimeoutSec: 45,
        },
      },
      {
        componentId: 'notification',
        meta: {
          name: 'NTF_Shortage',
          subject: 'Shortage Alert',
          body: 'Item short in bin.',
          shortcut: { appId: 'P4113', formId: 'W4113A', extraShortcutKey: true },
          oracleDeliveryChannel: 'BELL',
        },
      },
      {
        componentId: 'logic_extension',
        meta: {
          name: 'LEX_CreditCalc',
          parameters: [{ name: 'CustomerAN8', dataType: 'String', ioType: 'in', ddItem: 'AN8' }],
          statements: [{ op: 'assign' }],
          oracleLexAstVersion: 4,
        },
      },
    ]

    for (const entry of corpus) {
      const parsed = parseComponentDocument(entry.componentId, entry.meta, 'Fallback')
      expect(parsed).toBeDefined()
      if (!parsed) {
        continue
      }
      const edited = { ...parsed, description: `Edited ${entry.componentId}` }
      const serialized = serializeComponentDocument(edited)
      expect(serialized['shortDesc']).toBe(`Edited ${entry.componentId}`)
      for (const [key, val] of Object.entries(entry.meta)) {
        if (key.startsWith('oracle')) {
          expect(serialized[key]).toEqual(val)
        }
      }
    }
  })

  it('adds and removes step transformations through the keyed inspector edit', async () => {
    const client = createOfflineStudioClient()
    const single = await client.getSingleUdo('ORCH', 'ORCH_260101001')
    const opened = openWorkbenchDoc({ family: 'orchestration', single })
    if (opened.family !== 'orchestration') {
      throw new Error('Expected orchestration workbench doc')
    }
    const workbench: OrchestrationWorkbenchDoc = opened
    const draft = viewOrchestrationDraft(workbench)
    const keyMap = stepNodeKeyMap(draft, workbench.stepIndex)
    const stepKey = [...keyMap].find(([step]) => step.id === 'step_lookup_lot')?.[1]
    expect(stepKey).toBeDefined()
    const context: WorkbenchEditContext = { sessionId: 1, docLoadId: 1 }
    const ticketOf = (current: OrchestrationWorkbenchDoc): WorkbenchAsyncTicket => ({
      sessionId: context.sessionId,
      docLoadId: context.docLoadId,
      family: current.family,
      omwObjectName: current.server.omwObjectName,
      revision: current.revision,
      baseFingerprint: current.baseFingerprint,
    })
    const before = draft.steps[0]?.transformations.length ?? 0

    const added = commitTicketedStepInspectorEdit(
      workbench,
      ticketOf(workbench),
      context,
      stepKey as StepKey,
      (step) => ({
        ...step,
        transformations: [
          ...step.transformations,
          { target: 'Item', source: 'ItemNumber', extra: {} },
        ],
      }),
    )
    expect(added.kind).toBe('applied')
    expect(viewOrchestrationDraft(added.doc).steps[0]?.transformations).toHaveLength(before + 1)
    expect(viewOrchestrationDraft(added.doc).steps[0]?.transformations.at(-1)).toMatchObject({
      target: 'Item',
      source: 'ItemNumber',
    })

    const removed = commitTicketedStepInspectorEdit(
      added.doc,
      ticketOf(added.doc),
      context,
      stepKey as StepKey,
      (step) => ({ ...step, transformations: step.transformations.filter((_, i) => i !== before) }),
    )
    expect(removed.kind).toBe('applied')
    expect(viewOrchestrationDraft(removed.doc).steps[0]?.transformations).toHaveLength(before)
  })

  it('supports immutable graph editing (Rule branches, reorder, delete, transformations, inputs), Undo/Redo, local storage, and Git bundle export', async () => {
    const client = createOfflineStudioClient()
    const single = await client.getSingleUdo('ORCH', 'ORCH_260101001')
    const baseline = parseOrchestrationMetadata(single.metaData, {
      omwObjectName: single.omwObjectName,
      name: single.name,
      description: single.description,
      lifecycle: single.lifecycle,
    })

    // 1. Insert step into Rule FALSE branch & verify Undo/Redo
    let history = createDraftHistory(baseline)
    const afterBranchInsert = insertStepInDoc(
      history.present,
      {
        id: 'step_log_shortage',
        name: 'Log Shortage Audit',
        type: 'DataRequest',
        transformations: [],
        trueActions: [],
        falseActions: [],
        extra: {},
      },
      { kind: 'ruleBranch', ruleStepId: 'step_rule_lot_ok', branch: 'false' },
    )
    history = pushDraftRevision(history, afterBranchInsert)
    expect(history.present.steps[1]?.falseActions).toHaveLength(2)

    history = undoDraft(history)
    expect(history.present.steps[1]?.falseActions).toHaveLength(1)
    history = redoDraft(history)
    expect(history.present.steps[1]?.falseActions).toHaveLength(2)

    // 2. Reorder root steps, add & remove input, remove step
    let doc = moveStepInDoc(history.present, 'step_rule_lot_ok', 'up')
    expect(doc.steps[0]?.id).toBe('step_rule_lot_ok')

    doc = upsertOrchestrationInput(doc, { name: 'ReasonCode', type: 'String', extra: {} })
    expect(doc.inputs.some((i) => i.name === 'ReasonCode')).toBe(true)
    doc = removeOrchestrationInput(doc, 'ReasonCode')
    expect(doc.inputs.some((i) => i.name === 'ReasonCode')).toBe(false)

    doc = removeStepFromDoc(doc, 'step_log_shortage')
    expect(doc.steps[0]?.falseActions).toHaveLength(1)

    // 3. Persist & rehydrate per-scope patch draft (one key per scope)
    const store = createMemoryStore()
    const scope: DraftScope = {
      serverOrigin: 'offline',
      environment: 'SANDBOX',
      user: 'DEV_USER',
      componentId: 'orchestration',
      omwObjectName: baseline.omwObjectName,
    }
    const patches = diffOrchestrationToPatches(doc)
    const saved = saveScopedDraft(
      {
        scope,
        baselineSnapshot: baseline.rawSnapshot,
        baseFingerprint: baseline.sourceFingerprint,
        patches,
        lifecycle: baseline.lifecycle,
      },
      store,
    )
    expect(saved.ok).toBe(true)
    expect(store.getItem(buildScopedDraftStorageKey(scope))).not.toBeNull()
    const loaded = loadScopedDraft(scope, store)
    expect(loaded?.baseFingerprint).toBe(baseline.sourceFingerprint)
    const hydrated = hydrateScopedPatchDraft(loaded!, {
      snapshot: baseline.rawSnapshot,
      fingerprint: baseline.sourceFingerprint,
      lifecycle: baseline.lifecycle,
    })
    const hydratedDoc = parseOrchestrationMetadata(hydrated.snapshot, {
      omwObjectName: baseline.omwObjectName,
      name: baseline.name,
      lifecycle: hydrated.lifecycle,
    })
    expect(hydratedDoc.steps[0]?.id).toBe('step_rule_lot_ok')
    expect(hydrated.baseFingerprint).toBe(baseline.sourceFingerprint)
    expect(hydrated.hasBaselineConflict).toBe(false)

    // Wave A.6 / A7-3: when the server baseline advances, hydrating an older patch draft MUST
    // preserve the draft's original `baseFingerprint` and surface `hasBaselineConflict: true`.
    const newerServerFp = `${baseline.sourceFingerprint}-server-v2`
    const staleHydrated = hydrateScopedPatchDraft(loaded!, {
      snapshot: baseline.rawSnapshot,
      fingerprint: newerServerFp,
      lifecycle: baseline.lifecycle,
    })
    expect(staleHydrated.baseFingerprint).toBe(baseline.sourceFingerprint)
    expect(staleHydrated.baseFingerprint).not.toBe(newerServerFp)
    expect(staleHydrated.hasBaselineConflict).toBe(true)

    deleteScopedDraft(scope, store)
    expect(loadScopedDraft(scope, store)).toBeUndefined()

    // 4. Git review bundle contains all 6 artifacts & zero secret tokens
    const deps = await client.getDependencies('ORCH', baseline.omwObjectName)
    const bundle = buildOrchestratorGitBundle(doc, baseline, deps)
    const fileKeys = Object.keys(bundle.files)
    expect(fileKeys.some((k) => k.endsWith('/manifest.json'))).toBe(true)
    expect(fileKeys.some((k) => k.endsWith('/metadata.json'))).toBe(true)
    expect(fileKeys.some((k) => k.endsWith('/flow.mmd'))).toBe(true)
    expect(fileKeys.some((k) => k.endsWith('/statechart.xstate.json'))).toBe(true)
    expect(fileKeys.some((k) => k.endsWith('/dependencies.json'))).toBe(true)
    expect(fileKeys.some((k) => k.endsWith('/review.json'))).toBe(true)
    expect(JSON.stringify(bundle)).not.toContain('aisSessionCookie')
  })

  it('exposes allowlisted read-only table & form schema assistants both live and offline', async () => {
    expect(isAllowedStudioReadPath('/jderest/studio/datarequest/getTableOrView/F41021')).toBe(true)
    expect(isAllowedStudioReadPath('/jderest/studio/formrequest/getFormList/P4113')).toBe(true)
    expect(isAllowedStudioReadPath('/jderest/studio/formrequest/getVersionList/P4113')).toBe(true)
    expect(
      isAllowedStudioReadPath(
        '/jderest/studio/formrequest/getFormSpecs/P4113_W4113A/ZJDE0001/A/false/false',
      ),
    ).toBe(true)

    const offline = createOfflineStudioClient()
    const cols = await offline.getTableOrViewSchema('F41021')
    expect(cols.some((c) => c.alias === 'PQOH')).toBe(true)
    const forms = await offline.getApplicationForms('P4113')
    expect(forms.some((f) => f.formName === 'P4113_W4113A')).toBe(true)
    const controls = await offline.getFormSpecs('P4113_W4113A', 'ZJDE0001')
    expect(controls.some((c) => c.controlId === '1[20]')).toBe(true)

    const live = createStudioReadClient({
      allowInsecureHttp: true,
      session: {
        endpoint: 'http://localhost:7077',
        token: 'TOK',
        username: 'JDE',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async (input) => {
        const url = input
        if (url.includes('/getTableOrView/F41021')) {
          return new Response(
            JSON.stringify({
              columns: [{ alias: 'LITM', title: 'Item Number', dataType: 'String' }],
            }),
            { status: 200 },
          )
        }
        if (url.includes('/getFormList/P4113')) {
          return new Response(JSON.stringify([{ formName: 'P4113_W4113A', title: 'Transfers' }]), {
            status: 200,
          })
        }
        if (url.includes('/getVersionList/P4113')) {
          return new Response(JSON.stringify([{ version: 'ZJDE0001', title: 'Standard' }]), {
            status: 200,
          })
        }
        return new Response(
          JSON.stringify({
            controls: [{ controlId: '1[20]', label: 'Branch/Plant', editable: true }],
          }),
          { status: 200 },
        )
      },
    })

    expect((await live.getTableOrViewSchema('F41021'))[0]?.alias).toBe('LITM')
    expect((await live.getApplicationForms('P4113'))[0]?.formName).toBe('P4113_W4113A')
    expect((await live.getApplicationVersions('P4113'))[0]?.version).toBe('ZJDE0001')
    expect((await live.getFormSpecs('P4113_W4113A', 'ZJDE0001'))[0]?.controlId).toBe('1[20]')
  })
})
