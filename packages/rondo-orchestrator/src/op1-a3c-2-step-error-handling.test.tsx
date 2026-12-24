// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { installTestWebLocks } from './test/web-locks.ts'

import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  serializeOrchestrationMetadata,
  type StudioReadClient,
  type StudioWriteClient,
} from './index.ts'
import { optionMatches } from './inspector-primitives.tsx'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import { stepKeptAsSavedEntries } from './step-error-section.tsx'
import { STEP_OPTIONS } from './step-inspector.tsx'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

let root: ReturnType<typeof createRoot> | undefined
let restoreLocks: (() => void) | undefined
beforeEach(() => {
  restoreLocks = installTestWebLocks()
})
afterEach(() => {
  restoreLocks?.()
  restoreLocks = undefined
  root?.dispose()
  root = undefined
  document.body.replaceChildren()
  localStorage.clear()
})

interface MountOptions {
  readonly lifecycle?: 'reserved' | 'shared'
  readonly steps?: readonly Record<string, unknown>[]
}

async function mountStudio(opts: MountOptions = {}) {
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
  const base = createOfflineStudioClient()
  const savedSnapshots: Readonly<Record<string, unknown>>[] = []

  const readClient: StudioReadClient = {
    ...base,
    async getSingleUdo(udoType, id) {
      const single = await base.getSingleUdo(udoType, id)
      if (id !== 'ORCH_260101001') {
        return single
      }
      return {
        ...single,
        lifecycle: opts.lifecycle ?? 'reserved',
        metaData: {
          ...single.metaData,
          ...(opts.steps ? { orchestrationSteps: opts.steps } : {}),
        },
      }
    },
  }

  const baseWrite = createOfflineStudioWriteClient()
  const writeClient: StudioWriteClient = {
    ...baseWrite,
    async saveUdo(udoType, doc, subType, saveOpts) {
      savedSnapshots.push(saveOpts?.metaData ?? serializeOrchestrationMetadata(doc))
      return baseWrite.saveUdo(udoType, doc, subType, saveOpts)
    },
  }

  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  root.render(<OrchestratorStudio studioClient={readClient} studioWriteClient={writeClient} />)
  root.flush()
  async function settle(ms = 25) {
    await new Promise((resolve) => setTimeout(resolve, ms))
    root?.flush()
  }
  await settle()

  const aside = () =>
    container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')!
  const allButtons = (scope: ParentNode = container) =>
    Array.from(scope.querySelectorAll<HTMLButtonElement>('button'))
  const button = (label: string, scope: ParentNode = aside()) =>
    allButtons(scope).find(
      (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
    )
  const sectionHeaders = () =>
    allButtons(aside()).filter((b) => b.getAttribute('aria-controls')?.endsWith('-body'))
  const section = (title: string) =>
    sectionHeaders().find((b) =>
      Array.from(b.querySelectorAll('span')).some((span) => span.textContent === title),
    )
  const sectionBody = (title: string) => {
    const id = section(title)?.getAttribute('aria-controls')
    return id ? aside().querySelector<HTMLElement>(`#${CSS.escape(id)}`) : null
  }
  const controlForLabel = <T extends HTMLElement>(label: string, scope: ParentNode = aside()) => {
    const lbl = Array.from(scope.querySelectorAll<HTMLLabelElement>('label')).find(
      (l) => l.textContent?.trim() === label,
    )
    const id = lbl?.getAttribute('for')
    return id ? scope.querySelector<T>(`#${CSS.escape(id)}`) : null
  }

  return {
    container,
    aside,
    button,
    sectionHeaders,
    section,
    sectionBody,
    controlForLabel,
    liveStatus: () => aside().querySelector<HTMLElement>('[aria-live="polite"]'),
    async selectStep(stepId: string) {
      const card = container.querySelector<HTMLElement>(`[data-step-id="${stepId}"]`)
      expect(card, `step card ${stepId}`).not.toBeNull()
      card!.click()
      await settle()
    },
    async press(el: HTMLElement | null | undefined, ms = 25) {
      expect(el).toBeTruthy()
      el!.click()
      await settle(ms)
    },
    async typeValue(el: HTMLInputElement | HTMLTextAreaElement | null, value: string) {
      expect(el).not.toBeNull()
      el!.value = value
      el!.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
    },
    async filter(query: string) {
      const input = container.querySelector<HTMLInputElement>('#orch-inspector-filter')!
      input.value = query
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
    },
    async saveToStudio() {
      await this.press(button('Lifecycle and publishing', container))
      await this.press(button('Save to SANDBOX', container))
      await this.press(button('Close', container))
      return savedSnapshots.at(-1)!
    },
  }
}

describe('OP1-A3c-2: Step If this step fails (§5.6) and step-scoped Kept as saved', () => {
  it('AT1: replaces legacy Auto-Retry and free-text fallback with native continueOnError SegmentedControl, conditional errorResponseVariable, dynamic hints, and explicit false preservation', async () => {
    const ui = await mountStudio({
      steps: [
        {
          id: 'step_err_1',
          name: 'Check lot',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_260101010',
          continueOnError: false,
        },
      ],
    })

    await ui.selectStep('step_err_1')
    expect(ui.section('Iteration & Error Handling')).toBeUndefined()
    const errHeader = () => ui.section('If this step fails')
    expect(errHeader()).toBeDefined()
    expect(errHeader()?.textContent?.trim()).toBe('If this step fails')

    await ui.press(errHeader())
    const errBody = () => ui.sectionBody('If this step fails')!

    // Legacy controls are deleted.
    expect(errBody().textContent).not.toContain('Auto-Retry on Failure')
    expect(errBody().textContent).not.toContain('Exception / Fallback Orchestration UDO')
    expect(errBody().querySelector('#insp-step-retry-step_err_1')).toBeNull()
    expect(errBody().querySelector('#insp-step-err-step_err_1')).toBeNull()

    // SegmentedControl defaults to Stop the orchestration with stop hint; errorResponseVariable hidden.
    const group = errBody().querySelector<HTMLElement>(
      '[role="group"][aria-label="If this step fails"]',
    )
    expect(group).not.toBeNull()
    const stopBtn = ui.button('Stop the orchestration', group!)
    const contBtn = ui.button('Continue to the next step', group!)
    expect(stopBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(contBtn?.getAttribute('aria-pressed')).toBe('false')
    expect(errBody().textContent).toContain('No later step runs. Callers get the error')
    expect(ui.controlForLabel('Save the failed response to', errBody())).toBeNull()

    // Switching to Continue sets continueOnError: true, updates summary to Continues, reveals errorResponseVariable.
    await ui.press(contBtn)
    expect(errHeader()?.textContent).toContain('Continues')
    expect(errBody().textContent).toContain(
      "Later steps still run. The response reports this step's error",
    )
    expect(errBody().textContent).toContain('A variable later steps can read')
    const errVarInput = ui.controlForLabel<HTMLInputElement>(
      'Save the failed response to',
      errBody(),
    )
    expect(errVarInput).not.toBeNull()
    await ui.typeValue(errVarInput, 'FailedLotResponse')

    const savedContinue = await ui.saveToStudio()
    const stepAfterContinue = (savedContinue['orchestrationSteps'] as Record<string, unknown>[])[0]!
    expect(stepAfterContinue['continueOnError']).toBe(true)
    expect(stepAfterContinue['errorResponseVariable']).toBe('FailedLotResponse')

    // Switching back to Stop preserves explicit false from the server and hides Save the failed response to.
    await ui.press(ui.button('Stop the orchestration', errBody()))
    expect(errHeader()?.textContent?.trim()).toBe('If this step fails')
    expect(ui.controlForLabel('Save the failed response to', errBody())).toBeNull()
    expect(errBody().textContent).toContain('No later step runs. Callers get the error')

    const savedStop = await ui.saveToStudio()
    const stepAfterStop = (savedStop['orchestrationSteps'] as Record<string, unknown>[])[0]!
    expect(Object.hasOwn(stepAfterStop, 'continueOnError')).toBe(true)
    expect(stepAfterStop['continueOnError']).toBe(false)
  })

  it('AT2: edits additionalErrorText and exProcFireAndForget with Runs handler header summary and disables all controls in read-only mode', async () => {
    const ui = await mountStudio({
      steps: [
        {
          id: 'step_no_handler',
          name: 'Check lot',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_260101010',
        },
        {
          id: 'step_with_handler',
          name: 'Post transfer',
          type: 'ServiceRequest',
          subType: 'FORM_REQUEST',
          omwObjectName: 'SREQ_260101012',
          continueOnError: true,
          exceptionProcessType: 'ORCH',
          exceptionProcess: 'ORCH_ERR_1',
          exceptionProcessName: 'Alert Ops Handler',
        },
      ],
    })

    // Step without saved exception handler omits Don't wait for it to finish.
    await ui.selectStep('step_no_handler')
    await ui.press(ui.section('If this step fails'))
    expect(
      ui.controlForLabel("Don't wait for it to finish", ui.sectionBody('If this step fails')!),
    ).toBeNull()

    // Step with saved exceptionProcess shows Runs <handlerName> in header summary and edits both native keys.
    await ui.selectStep('step_with_handler')
    const errHeader = () => ui.section('If this step fails')
    expect(errHeader()?.textContent).toContain('Continues · Runs Alert Ops Handler')
    const errBody = () => ui.sectionBody('If this step fails')!

    expect(errBody().textContent).toContain('Added to the error callers receive')
    const textArea = ui.controlForLabel<HTMLTextAreaElement>('Add to the error message', errBody())
    expect(textArea).not.toBeNull()
    expect(textArea?.tagName).toBe('TEXTAREA')
    await ui.typeValue(textArea, 'Check warehouse lot hold status.')

    const exFafSwitch = ui.controlForLabel<HTMLButtonElement>(
      "Don't wait for it to finish",
      errBody(),
    )
    expect(exFafSwitch).not.toBeNull()
    await ui.press(exFafSwitch)

    const saved = await ui.saveToStudio()
    const savedStep = (saved['orchestrationSteps'] as Record<string, unknown>[])[1]!
    expect(savedStep['additionalErrorText']).toBe('Check warehouse lot hold status.')
    expect(savedStep['exProcFireAndForget']).toBe(true)

    // Toggling Don't wait for it to finish back off preserves explicit false.
    await ui.press(ui.controlForLabel<HTMLButtonElement>("Don't wait for it to finish", errBody()))
    const savedOff = await ui.saveToStudio()
    const savedStepOff = (savedOff['orchestrationSteps'] as Record<string, unknown>[])[1]!
    expect(savedStepOff['exProcFireAndForget']).toBe(false)

    // Read-only mode disables every control in If this step fails.
    root?.dispose()
    const ro = await mountStudio({
      lifecycle: 'shared',
      steps: [
        {
          id: 'step_ro_err',
          name: 'Post transfer',
          type: 'ServiceRequest',
          subType: 'FORM_REQUEST',
          omwObjectName: 'SREQ_260101012',
          continueOnError: true,
          errorResponseVariable: 'ErrResp',
          additionalErrorText: 'Hold check failed',
          exceptionProcessType: 'ORCH',
          exceptionProcess: 'ORCH_ERR_1',
          exProcFireAndForget: true,
        },
      ],
    })
    await ro.selectStep('step_ro_err')
    expect(ro.section('If this step fails')?.textContent).toContain('Continues · Runs ORCH_ERR_1')
    await ro.press(ro.section('If this step fails'))
    const roBody = ro.sectionBody('If this step fails')!
    const roControls = Array.from(
      roBody.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement>(
        'button, input, textarea',
      ),
    )
    expect(roControls.length).toBeGreaterThanOrEqual(5)
    for (const ctrl of roControls) {
      expect(ctrl.disabled).toBe(true)
    }
  })

  it('AT3: surfaces step-scoped unverified wire keys in Kept as saved without editing or rewriting them', async () => {
    const rawExcInputs = [{ name: 'Err', value: 'x' }]
    const ui = await mountStudio({
      steps: [
        {
          id: 'step_unverified',
          name: 'Check lot',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_260101010',
          retryCount: 3,
          exceptionProcessType: 'ORCH',
          exceptionProcess: 'ORCH_ERR_1',
          excInputs: rawExcInputs,
          whileLoopWait: 5,
          allowInputObject: true,
          numberThreads: 4,
          resumingOrch: 'ORCH_RESUME_1',
        },
      ],
    })

    await ui.selectStep('step_unverified')
    const kept = ui
      .aside()
      .querySelector<HTMLElement>(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      )
    expect(kept).not.toBeNull()
    expect(kept?.textContent).toContain(
      "Can't be changed in Rondo. Saved to JD Edwards as it is.8 settings",
    )

    // Expand Kept as saved and verify all unverified step keys are listed read-only.
    await ui.press(kept!.querySelector<HTMLButtonElement>('button'))
    const keptText = kept!.textContent ?? ''
    for (const expectedText of [
      'Retry count',
      '3',
      'Exception process type',
      'ORCH',
      'Exception process',
      'ORCH_ERR_1',
      'Exc inputs',
      '1 item',
      'While loop wait',
      'Allow input object',
      'Number threads',
      'Resuming orch',
      'ORCH_RESUME_1',
    ]) {
      expect(keptText, expectedText).toContain(expectedText)
    }
    expect(kept!.querySelectorAll('input, textarea, select')).toHaveLength(0)

    // Edit an allowed control (additionalErrorText) and verify every unverified key round-trips untouched.
    await ui.press(ui.section('If this step fails'))
    const errBody = ui.sectionBody('If this step fails')!
    await ui.typeValue(
      ui.controlForLabel<HTMLTextAreaElement>('Add to the error message', errBody),
      'Audit note',
    )

    const saved = await ui.saveToStudio()
    const savedStep = (saved['orchestrationSteps'] as Record<string, unknown>[])[0]!
    expect(savedStep['additionalErrorText']).toBe('Audit note')
    expect(savedStep['retryCount']).toBe(3)
    expect(savedStep['exceptionProcessType']).toBe('ORCH')
    expect(savedStep['exceptionProcess']).toBe('ORCH_ERR_1')
    expect(savedStep['excInputs']).toEqual(rawExcInputs)
    expect(savedStep['whileLoopWait']).toBe(5)
    expect(savedStep['allowInputObject']).toBe(true)
    expect(savedStep['numberThreads']).toBe(4)
    expect(savedStep['resumingOrch']).toBe('ORCH_RESUME_1')

    // Direct unit checks on stepKeptAsSavedEntries classification, exclusion, and filtering.
    const classified = stepKeptAsSavedEntries({
      id: 's1',
      name: 'Step 1',
      type: 'DataRequest',
      retryCount: 3,
      errorHandler: 'NTF_Legacy',
      transformations: [],
      trueActions: [],
      falseActions: [],
      extra: {
        fireAndForget: true,
        errorResponseVariable: 'ErrVar',
        additionalErrorText: 'Note',
        exProcFireAndForget: false,
        exceptionProcessType: 'ORCH',
        exceptionProcess: 'ORCH_ERR_1',
        excInputs: rawExcInputs,
        whileLoopWait: 5,
        vendorFlag: 'keep-me',
      },
    })
    expect(classified.map((e) => [e.key, e.reason, e.specRef])).toEqual([
      ['retryCount', 'read-only', undefined],
      ['errorHandler', 'read-only', undefined],
      ['exceptionProcessType', 'unverified-wire-spelling', '5.6'],
      ['exceptionProcess', 'unverified-wire-spelling', '5.6'],
      ['excInputs', 'unverified-wire-spelling', '5.6'],
      ['whileLoopWait', 'unverified-wire-spelling', '5.5'],
      ['vendorFlag', 'unmodeled', undefined],
    ])
    expect(
      stepKeptAsSavedEntries(
        {
          id: 's1',
          name: 'Step 1',
          type: 'DataRequest',
          retryCount: 3,
          transformations: [],
          trueActions: [],
          falseActions: [],
          extra: { whileLoopWait: 5 },
        },
        'Loop wait',
      ).map((e) => e.key),
    ).toEqual(['whileLoopWait'])
    expect(
      stepKeptAsSavedEntries(
        {
          id: 's1',
          name: 'Step 1',
          type: 'DataRequest',
          retryCount: 3,
          transformations: [],
          trueActions: [],
          falseActions: [],
          extra: {},
        },
        'zilch',
      ),
    ).toEqual([])
  })

  it('AT4: renders all 4 Step sections in §5 order and filters If this step fails options with mark highlights and live match counts', async () => {
    for (const term of [
      'continueOnError',
      'errorResponseVariable',
      'additionalErrorText',
      'Stop the orchestration',
      'Continue to the next step',
    ]) {
      expect(
        STEP_OPTIONS.some((o) => optionMatches(o, term)),
        term,
      ).toBe(true)
    }

    const ui = await mountStudio({
      steps: [
        {
          id: 'step_filter',
          name: 'Check lot',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_260101010',
          continueOnError: true,
          errorResponseVariable: 'ErrPayloadVar',
          additionalErrorText: 'LotFailureNote',
          exceptionProcess: 'ORCH_ERR_1',
        },
      ],
    })

    await ui.selectStep('step_filter')
    const sectionTitles = ui
      .sectionHeaders()
      .map((btn) => btn.querySelectorAll('span')[0]?.textContent?.trim())
    expect(sectionTitles).toEqual([
      'Step',
      'Mappings',
      'Run behavior',
      'If this step fails',
      "Can't be changed in Rondo. Saved to JD Edwards as it is.",
    ])

    for (const query of [
      'continueOnError',
      'errorResponseVariable',
      'additionalErrorText',
      'Stop the orchestration',
      'Continue to the next step',
      'exProcFireAndForget',
      'ErrPayloadVar',
      'LotFailureNote',
    ]) {
      await ui.filter(query)
      expect(ui.section('If this step fails')?.getAttribute('aria-expanded'), query).toBe('true')
      expect(ui.section('Step'), query).toBeUndefined()
      expect(ui.section('Mappings'), query).toBeUndefined()
      expect(ui.section('Run behavior'), query).toBeUndefined()
      expect(ui.liveStatus()?.textContent, query).toMatch(/^\d+ match(?:es)?$/)
      const marks = Array.from(ui.aside().querySelectorAll('mark')).map((m) =>
        m.textContent?.toLowerCase(),
      )
      expect(marks, query).toContain(query.toLowerCase())
    }

    await ui.filter('zilch')
    expect(ui.section('If this step fails')).toBeUndefined()
    expect(ui.liveStatus()?.textContent).toContain('No options match “zilch”')
  })
})
