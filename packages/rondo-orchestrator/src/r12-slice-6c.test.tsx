// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  applyCanvasCommand,
  admitLiveExecution,
  createLiveDebugTicketGuard,
  createLiveStudioDebugController,
  createOfflineStudioClient,
  createStepBaseline,
  foldStepIdentity,
  openWorkbenchDoc,
  parseOrchestrationMetadata,
  stepNodeKeyMap,
  viewOrchestrationDraft,
  type StepKey,
} from './core.ts'
import { OrchestratorStudio } from './index.ts'
import { resolveLintIssueJump } from './OrchestratorStudio.tsx'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
CSSStyleSheet.prototype.insertRule = () => 0

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function clickButton(container: HTMLElement, text: string, role?: 'tab'): void {
  const selector = role ? `button[role="${role}"]` : 'button'
  const btn = Array.from(container.querySelectorAll<HTMLButtonElement>(selector)).find((b) =>
    b.textContent?.includes(text),
  )
  expect(btn, `Expected button "${text}"`).toBeDefined()
  btn?.click()
}

async function mountStudio(
  rows: readonly Record<string, unknown>[],
  inputs: readonly Record<string, unknown>[] = [],
): Promise<{
  readonly container: HTMLElement
  readonly root: ReturnType<typeof createRoot>
}> {
  const name = 'ORCH_Slice6c'
  const base = createOfflineStudioClient()
  const item = {
    componentId: 'orchestration' as const,
    udoType: 'ORCH' as const,
    omwObjectName: name,
    name,
    description: `${name} description`,
    productCode: '41',
    category: 'Warehouse',
    group: 'Shared' as const,
    lifecycle: 'personal' as const,
    updatedAt: '2026-12-15 00:00:00',
    owner: 'JDE_DEV',
  }
  const metaData = {
    name,
    shortDesc: `${name} description`,
    description: `${name} description`,
    productCode: '41',
    inputs,
    orchestrationSteps: rows,
  }
  const readClient = {
    ...base,
    async listComponentTree(componentId: Parameters<typeof base.listComponentTree>[0]) {
      return componentId === 'orchestration' ? [item] : []
    },
    async getSingleUdo(udoType: Parameters<typeof base.getSingleUdo>[0], omwObjectName: string) {
      if (omwObjectName !== name) {
        return base.getSingleUdo(udoType, omwObjectName)
      }
      return {
        omwObjectName: name,
        name,
        udoType,
        description: `${name} description`,
        productCode: '41',
        category: 'Warehouse',
        lifecycle: 'personal' as const,
        metaData: structuredClone(metaData),
        rawEnvelope: {},
      }
    },
    async getDependencies() {
      return []
    },
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(<OrchestratorStudio studioClient={readClient} />)
  root.flush()
  await flushMicrotasks()
  root.flush()
  return { container, root }
}

function keyByStepName(
  doc: ReturnType<typeof parseOrchestrationMetadata>,
  stepIndex: ReturnType<typeof foldStepIdentity>['index'],
  name: string,
): StepKey {
  for (const [step, key] of stepNodeKeyMap(doc, stepIndex)) {
    if (step.name === name) {
      return key
    }
  }
  throw new Error(`Missing step ${name}`)
}

function requestBodyOf(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>
}

describe('R12 slice 6c: lint jumps, variable lineage and live debugger paths use StepKeys', () => {
  const roots: { dispose(): void }[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    globalThis.localStorage?.clear()
  })

  it('Inspect step selects a nested lint target rather than its root ancestor', async () => {
    const mounted = await mountStudio([
      {
        id: 'rule_root',
        name: 'Root Rule',
        type: 'Rule',
        omwObjectName: 'RULE_ROOT',
        trueActions: [
          {
            id: 'nested_warn',
            name: 'Nested Warning',
            type: 'Notification',
            omwObjectName: 'NTF_NESTED',
            continueOnError: true,
          },
        ],
        falseActions: [],
      },
    ])
    roots.push(mounted.root)
    clickButton(mounted.container, 'Diff & Source', 'tab')
    await flushMicrotasks()
    mounted.root.flush()
    clickButton(mounted.container, 'Inspect step →')
    await flushMicrotasks()
    mounted.root.flush()
    if (mounted.container.textContent?.includes('Show Inspector')) {
      clickButton(mounted.container, 'Show Inspector')
      await flushMicrotasks()
      mounted.root.flush()
    }

    const nestedInput = mounted.container.querySelector<HTMLInputElement>(
      '#insp-step-name-nested_warn',
    )
    expect(nestedInput?.value).toBe('Nested Warning')
    expect(mounted.container.querySelector('#insp-step-name-rule_root')).toBeNull()
  })

  it('Inspect step for a step deleted after linting selects nothing and explains why', () => {
    const name = 'ORCH_Slice6cStale'
    const opened = openWorkbenchDoc({
      family: 'orchestration',
      single: {
        omwObjectName: name,
        name,
        description: 'stale lint target',
        udoType: 'ORCH',
        productCode: '41',
        lifecycle: 'personal',
        metaData: {
          name,
          orchestrationSteps: [
            { id: 'step_alpha', name: 'Alpha', type: 'Notification' },
            { id: 'step_beta', name: 'Beta', type: 'Custom' },
          ],
        },
        rawEnvelope: {},
      },
    })
    if (opened.family !== 'orchestration') {
      throw new Error('Expected orchestration workbench doc')
    }
    const keyMap = stepNodeKeyMap(viewOrchestrationDraft(opened), opened.stepIndex)
    const beta = [...keyMap].find(([step]) => step.name === 'Beta')?.[1]
    expect(beta).toBeDefined()
    if (beta === undefined) {
      return
    }
    const before = resolveLintIssueJump(opened, viewOrchestrationDraft(opened), 'steps[1]')
    expect(before).toEqual({ kind: 'step', key: beta })
    const deleted = applyCanvasCommand(
      opened,
      {
        ticket: {
          sessionId: 1,
          docLoadId: 2,
          family: opened.family,
          omwObjectName: opened.server.omwObjectName,
          revision: opened.revision,
          baseFingerprint: opened.baseFingerprint,
        },
        action: { kind: 'delete', key: beta },
      },
      { sessionId: 1, docLoadId: 2 },
    )
    expect(deleted.kind).toBe('applied')
    const after = resolveLintIssueJump(deleted.doc, viewOrchestrationDraft(deleted.doc), 'steps[1]')
    expect(after.kind).toBe('missing')
    if (after.kind === 'missing') {
      expect(after.notice.headline).toBe('Step no longer exists')
      expect(after.notice.detail).toContain('no longer in this document')
    }
  })

  it('variable lineage highlights only the duplicate-ID step that consumes the input', async () => {
    const mounted = await mountStudio(
      [
        {
          id: 'rule_branch',
          name: 'Choose Branch',
          type: 'Rule',
          trueActions: [
            {
              id: 'dup',
              name: 'Consumer Duplicate',
              type: 'Notification',
              transformations: [{ input: 'BranchPlant', output: 'Consumed' }],
            },
          ],
          falseActions: [{ id: 'dup', name: 'Other Duplicate', type: 'Notification' }],
        },
      ],
      [{ name: 'BranchPlant', type: 'String', required: true }],
    )
    roots.push(mounted.root)
    clickButton(mounted.container, 'Inputs (1)')
    await flushMicrotasks()
    mounted.root.flush()
    const traceInput = Array.from(
      mounted.container.querySelectorAll<HTMLButtonElement>('button'),
    ).find((button) => button.textContent?.includes('BranchPlant'))
    expect(traceInput).toBeDefined()
    traceInput?.click()
    await flushMicrotasks()
    mounted.root.flush()

    const cards = Array.from(
      mounted.container.querySelectorAll<HTMLElement>('[data-step-id="dup"]'),
    )
    expect(cards).toHaveLength(2)
    const consumer = cards.find((card) => card.getAttribute('aria-label') === 'Consumer Duplicate')
    const other = cards.find((card) => card.getAttribute('aria-label') === 'Other Duplicate')
    expect(consumer?.textContent).toContain('Reads Consumed')
    expect(other?.textContent).not.toContain('Reads Consumed')
    expect(other?.className).not.toBe(consumer?.className)
  })

  it('live debugger sends root step paths, refuses nested breakpoints, and leaves unknown trace paths unlinked', async () => {
    const doc = parseOrchestrationMetadata(
      {
        name: 'ZZ_Slice6c',
        orchestrationSteps: [
          { id: 'root_a', name: 'Root Zero', type: 'Notification', tag: 'root' },
          {
            id: 'rule_b',
            name: 'Root Rule',
            type: 'Rule',
            tag: 'rule',
            trueActions: [{ id: '0', name: 'Nested Zero ID', type: 'Notification', tag: 'nested' }],
            falseActions: [],
          },
        ],
      },
      {
        omwObjectName: 'ORC_Slice6c',
        name: 'ZZ_Slice6c',
        description: '',
        productCode: '55',
      },
    )
    const stepIndex = foldStepIdentity(
      createStepBaseline({ namespace: 'slice6c-live', snapshot: doc.rawSnapshot }),
      [],
    ).index
    const rootKey = keyByStepName(doc, stepIndex, 'Root Zero')
    const ruleKey = keyByStepName(doc, stepIndex, 'Root Rule')
    const nestedKey = keyByStepName(doc, stepIndex, 'Nested Zero ID')
    const session = {
      endpoint: 'http://localhost:7077',
      token: 'TOK',
      username: 'JDE',
      environment: 'JDV920',
      role: '*ALL',
    }

    const rootRequests: Record<string, unknown>[] = []
    async function admitDebug(payload: Record<string, unknown>) {
      const { client } = createFakeOrchestrationClient(async () => ({}))
      const enterpriseOne = { client, user: { userId: 'JDE', environment: 'JDV920' } }
      const admission = await admitLiveExecution(
        { enterpriseOne },
        {
          doc,
          payload,
          target: {
            omwObjectName: doc.omwObjectName,
            orchestrationName: doc.name,
            environment: 'JDV920',
            catalogEnvironment: 'JDV920',
            hostOrigin: 'http://localhost:7077',
            catalogOrigin: 'http://localhost:7077',
            ambiguousName: false,
            verifiedOmwIdentity: true,
            metadataStale: false,
            hasUnsavedDraftEdits: false,
            confirmedDeployedVersionDespiteDraft: false,
            confirmedByOperator: true,
          },
        },
      )
      if (admission.status !== 'admitted') {
        throw new Error('Expected live debug admission')
      }
      return createLiveDebugTicketGuard(enterpriseOne, admission.ticket, {
        isTicketStillValid: () => true,
      })
    }
    const rootDbg = createLiveStudioDebugController(
      { doc, stepIndex },
      {
        ticketGuard: await admitDebug({}),
        allowInsecureHttp: true,
        session,
        fetch: async (_input, init) => {
          rootRequests.push(requestBodyOf(init))
          return new Response(
            JSON.stringify({
              jde__debugNextStep: '0',
              jde__debugTrace: '0|1|7|0.trueActions.0',
              jde__debugData: [],
            }),
            { status: 200 },
          )
        },
      },
    )
    expect(rootDbg.toggleBreakpoint(rootKey).breakpoints).toEqual([rootKey])
    const startSnap = await rootDbg.start({})
    expect(rootRequests[0]?.['jde__debugBreakpoints']).toBe('0')
    expect(startSnap.currentStepKey).toBe(rootKey)
    expect(startSnap.executedSteps.map((step) => step.stepKey)).toEqual([
      rootKey,
      ruleKey,
      undefined,
      undefined,
    ])
    expect(startSnap.executedSteps[2]?.stepName).toBe('7')
    expect(startSnap.executedSteps[3]?.stepName).toBe('0.trueActions.0')

    const nestedRequests: Record<string, unknown>[] = []
    const nestedDbg = createLiveStudioDebugController(
      { doc, stepIndex },
      {
        ticketGuard: await admitDebug({}),
        allowInsecureHttp: true,
        session,
        fetch: async (_input, init) => {
          nestedRequests.push(requestBodyOf(init))
          return new Response(JSON.stringify({ jde__debugNextStep: '0', jde__debugData: [] }), {
            status: 200,
          })
        },
      },
    )
    const refused = nestedDbg.toggleBreakpoint(nestedKey)
    expect(refused.breakpoints).toEqual([])
    expect(refused.errorMessage).toMatch(/root steps/i)
    expect(refused.errorMessage).toMatch(/nested/i)
    expect(nestedRequests).toHaveLength(0)
    const nestedStart = await nestedDbg.start({})
    expect(nestedStart.breakpoints).toEqual([])
    expect(JSON.stringify(nestedRequests)).not.toContain(nestedKey)
    expect(nestedRequests[0]?.['jde__debugBreakpoints']).toBe('')
  })
})
