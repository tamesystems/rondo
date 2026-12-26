// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'

import { handleOrchestratorMcpRequest } from '../../../scripts/mcp-orchestrator.ts'
import {
  compareEnvironmentClosure,
  createOfflineStudioClient,
  createOfflineTargetEnvClient,
  OrchestratorStudio,
  synthesizeOrchestrationBlueprint,
} from './index.ts'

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

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 35))
}

function clickButton(container: HTMLElement, text: string): void {
  const btn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    b.textContent?.includes(text),
  )
  expect(btn, `Expected button "${text}"`).toBeDefined()
  btn?.click()
}

describe('World-Class Orchestrator Studio — Env Compare, AI Architect & MCP Server', () => {
  it('compares recursive UDO closure across JDV920 → JPY920 & JPD920 and flags hardcoded DV refs', async () => {
    const src = createOfflineStudioClient()
    const py = createOfflineTargetEnvClient('JPY920')
    const report = await compareEnvironmentClosure({
      sourceClient: src,
      targetClient: py,
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_260101001',
    })
    expect(report.sourceEnv).toBe('SANDBOX')
    expect(report.targetEnv).toBe('JPY920')
    expect(report.entries.length).toBeGreaterThanOrEqual(2)
    expect(report.entries.some((e) => e.status === 'modified')).toBe(true)
    expect(report.manifest.totalObjects).toBe(report.entries.length)
  })

  it('synthesizes a schema-grounded Orchestration + Logic Extension + Groovy blueprint that passes all preflight gates', async () => {
    const client = createOfflineStudioClient()
    const result = await synthesizeOrchestrationBlueprint(
      'Parse GS1 barcode in Groovy, check F41021 availability, compute ATP in a Logic Extension, post P4113 transfer or notify buyer.',
      client,
    )
    expect(result.verification.allPassed).toBe(true)
    expect(result.verification.graphAcyclic).toBe(true)
    expect(result.groovyScript).toBeDefined()
    expect(result.logicExtension).toBeDefined()
    expect(result.groundedTables.some((t) => t.table === 'F41021' && t.columns.length > 0)).toBe(
      true,
    )
    expect(result.groundedForms.some((f) => f.app === 'P4113')).toBe(true)
  })

  it('responds cleanly to JSON-RPC 2.0 MCP initialize, tools/list, and tools/call requests', async () => {
    const init = await handleOrchestratorMcpRequest({ id: 1, method: 'initialize' })
    expect(init.error).toBeUndefined()

    const list = await handleOrchestratorMcpRequest({ id: 2, method: 'tools/list' })
    const tools = (list.result as { tools: readonly { name: string }[] }).tools
    expect(tools.length).toBe(11)
    expect(tools.map((t) => t.name)).toContain('orch_synthesize_blueprint')

    const lint = await handleOrchestratorMcpRequest({
      id: 3,
      method: 'tools/call',
      params: { name: 'orch_lint_groovy', arguments: { script: 'System.exit(0)' } },
    })
    const text = (lint.result as { content: readonly { text: string }[] }).content[0]?.text ?? ''
    expect(text).toContain('GRV_SYSTEM_EXIT')

    const verify = await handleOrchestratorMcpRequest({
      id: 4,
      method: 'tools/call',
      params: { name: 'orch_verify_workspace', arguments: { sample: true } },
    })
    const verifyText =
      (verify.result as { content: readonly { text: string }[] }).content[0]?.text ?? ''
    expect(verifyText).toContain('"ok": true')
  })
})

describe('<OrchestratorStudio /> World-Class UI Flows (W1–W8)', () => {
  const roots: { dispose(): void }[] = []
  const originalInnerWidth = window.innerWidth

  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true, writable: true })
  })

  afterEach(() => {
    for (const r of roots.splice(0)) {
      r.dispose()
    }
    Object.defineProperty(window, 'innerWidth', {
      value: originalInnerWidth,
      configurable: true,
      writable: true,
    })
    document.body.innerHTML = ''
  })

  it('supports inline + insertion, Visual Wire Mapper, Ops Failed Run 1-click Debug, Form Recorder, Compare Envs, and AI Architect', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={createOfflineStudioClient()} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    // W1: Inline + edge insert directly on FlowCanvas
    const plusBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add a step here"][data-insert-slot="root:0"]',
    )
    expect(plusBtn).not.toBeNull()
    plusBtn?.click()
    await flushMicrotasks()
    clickButton(container, 'Logic extension')
    await flushMicrotasks()
    expect(container.textContent).toContain('New LogicExtension Step')

    // W2: Open Inspector (collapsed by default on 1024px happy-dom viewport) & toggle Visual Wire Mapper
    if (container.textContent?.includes('Show Inspector')) {
      clickButton(container, 'Show Inspector')
      await flushMicrotasks()
    }
    clickButton(container, 'Map visually')
    await flushMicrotasks()
    expect(container.textContent).toContain('Available values')
    expect(container.textContent).toContain('Step inputs')

    // W5 + W6: Ops tab → Pause job + 1-click replay of the recorded payload → jumps to Flow with latency badges
    clickButton(container, 'Ops')
    await flushMicrotasks()
    expect(container.textContent).toContain('Failed runs (')
    clickButton(container, 'Pause')
    await flushMicrotasks()
    expect(container.textContent).toContain('Resume')
    // The unconfirmed run leads the inbox; the open orchestration's run is the second row.
    const replays = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('Replay recorded payload (no JDE call)'),
    )
    expect(replays).toHaveLength(3)
    replays[1]!.click()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Step debugger')
    expect(container.textContent).toContain('ms')

    // W8: Open AI Architect modal → Create and check orchestration → Apply
    clickButton(container, 'Draft from description')
    await flushMicrotasks()
    expect(container.querySelector('#ai-architect-prompt')).toBeInstanceOf(HTMLTextAreaElement)
    expect(container.querySelector('label[for="ai-architect-prompt"]')?.textContent).toContain(
      'Orchestration description',
    )
    clickButton(container, 'Create and check orchestration')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('All checks passed')
    clickButton(container, 'Apply to Studio draft')
    await flushMicrotasks()
    expect(container.textContent).toContain('Applied AI blueprint')

    // W4: Open Lifecycle and publishing → Compare environments → Compare with JPY920
    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    clickButton(container, 'Compare environments')
    await flushMicrotasks()
    clickButton(container, 'Compare with JPY920')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Download promotion manifest + rollback')
    clickButton(container, 'Close')
    await flushMicrotasks()

    // W3: Switch to Form Requests → Record Live Form → edit field → Compile to Form Request
    const select = container.querySelector<HTMLSelectElement>('#orch-component-type')
    if (select) {
      select.value = 'form_request'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Record Live Form')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'OK (Post Transfer)')
    await flushMicrotasks()
    clickButton(container, 'Compile to Form Request')
    await flushMicrotasks()
    expect(container.textContent).toContain('Compiled to Form Request')

    // Inline-editable Form Actions inside FormRequestEditor (no static read-only chips)
    const firstActionBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-controls="fr-act-row-0-editor"]',
    )
    expect(firstActionBtn).not.toBeNull()
    firstActionBtn?.click()
    await flushMicrotasks()
    root.flush()
    const ctrlInput = container.querySelector<HTMLInputElement>('#fr-ac-0')
    expect(ctrlInput).not.toBeNull()
  })

  it('shows calm Read-Only Environment Mode pill for JPD920, avoids nested buttons on FlowCanvas, and opens wide SVG Wire Mapper modal', async () => {
    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true, writable: true })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <OrchestratorStudio
        studioClient={createOfflineStudioClient()}
        enterpriseOne={{
          user: { userId: 'PROD_BA', environment: 'JPD920' },
          client: {
            async invoke() {
              return {}
            },
          },
        }}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()

    // Calm Environment Mode pill for PD
    const envPill = container.querySelector('[data-env-mode="read-only"]')
    expect(envPill?.textContent).toContain('Local draft · JPD920 read-only')

    // WCAG: zero nested <button> inside [role="button"] in FlowCanvas step cards
    const stepCards = [...container.querySelectorAll('[data-step-id]')]
    expect(stepCards.length).toBeGreaterThan(0)
    for (const card of stepCards) {
      expect(card.getAttribute('role')).not.toBe('button')
    }

    // Open Inspector (collapsed by default on narrow viewports) and launch Visual Wire Mapper modal
    const showInsp = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Show Inspector'),
    )
    showInsp?.click()
    await flushMicrotasks()
    root.flush()
    const firstCard = container.querySelector<HTMLElement>('[data-step-id]')
    expect(firstCard).not.toBeNull()
    firstCard?.click()
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Map visually')
    await flushMicrotasks()
    root.flush()
    const dialog = container.querySelector('dialog')
    expect(dialog).not.toBeNull()
    expect(dialog?.querySelector('svg[aria-label*="Visual variable mapping wires"]')).not.toBeNull()
  })

  async function mountStudio(): Promise<{
    container: HTMLElement
    root: ReturnType<typeof createRoot>
  }> {
    const client = createOfflineStudioClient()
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<OrchestratorStudio studioClient={client} />)
    root.flush()
    await flushMicrotasks()
    root.flush()
    return { container, root }
  }

  async function clickAndFlush(
    container: HTMLElement,
    root: ReturnType<typeof createRoot>,
    label: string,
  ): Promise<void> {
    clickButton(container, label)
    await flushMicrotasks()
    root.flush()
  }

  it('humanises step kind badges on the flow canvas and collapses Kept as saved cleanly', async () => {
    const { container, root } = await mountStudio()

    // Flow canvas renders humanised step kind labels ("Data Request", not "DataRequest")
    expect(container.textContent).toContain('Data request')
    expect(container.textContent).not.toContain('DataRequest')

    if (container.textContent?.includes('Show Inspector')) {
      await clickAndFlush(container, root, 'Show Inspector')
    }
    container.querySelector<HTMLElement>('[data-flow-node="start"] button')!.click()
    await flushMicrotasks()
    root.flush()

    const orchKept = container.querySelector(
      '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
    )
    expect(orchKept).not.toBeNull()
    expect(orchKept!.textContent).toContain(
      "Can't be changed in Rondo. Saved to JD Edwards as it is.7 settings",
    )
    expect(orchKept!.textContent).not.toContain('server fixture')
    expect(orchKept!.textContent).not.toContain('inputTypes[0].type')

    const showBtn = orchKept!.querySelector<HTMLButtonElement>('button')
    expect(showBtn).not.toBeNull()
    showBtn!.click()
    await flushMicrotasks()
    root.flush()
    expect(orchKept!.textContent).toContain('Input types and date variants')
    expect(orchKept!.textContent).toContain('Monitoring enabled')
  })

  it('scopes Kept as saved and hides flow tools when opening a component from All types', async () => {
    const { container, root } = await mountStudio()

    await clickAndFlush(container, root, 'All 19 component types')
    await clickAndFlush(container, root, 'SREQ_F41021_Availability')
    // A component has no inspector rail to show.
    expect(container.textContent).not.toMatch(/Show Inspector|Hide Inspector/)

    const tabs = [...container.querySelectorAll('[role="tab"]')].map((el) => el.textContent?.trim())
    expect(tabs).toContain('Editor')
    expect(tabs).not.toContain('Flow')
    expect(container.textContent).not.toContain('Draft from description')
    expect(container.textContent).toContain('4 filters')
    expect(container.textContent).toContain('6 columns')
    expect(container.textContent).toContain('Return all columns')

    expect(container.querySelector('[aria-label="Step and Orchestration Inspector"]')).toBeNull()
    const identity = container.querySelector('[role="group"][aria-label="Identity"]')
    expect(identity?.textContent).toContain('SREQ_')
    expect(
      identity!.querySelector(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      ),
    ).toBeNull()
    expect(
      container.querySelectorAll(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      ).length,
    ).toBe(1)

    const modeBar = container.querySelector<HTMLElement>('[data-editor-mode-bar]')
    expect(modeBar).not.toBeNull()
    const modeButtons = Array.from(modeBar!.querySelectorAll<HTMLButtonElement>('button'))
    expect(modeButtons).toHaveLength(2)
    expect(modeButtons.every((btn) => btn.disabled)).toBe(true)
    expect(modeBar!.textContent).toContain("Request type can't be changed in Rondo")
  })
})
