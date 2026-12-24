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
  type UdoCatalogItem,
} from './index.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'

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

interface CustomOrchOptions {
  readonly lifecycle?: 'reserved' | 'shared'
  readonly extraMeta?: Readonly<Record<string, unknown>>
  readonly schedules?: readonly UdoCatalogItem[]
}

const DUPLICATE_NAME_SCHEDULES: readonly UdoCatalogItem[] = [
  {
    componentId: 'schedule',
    udoType: 'SCHEDULE',
    omwObjectName: 'SCH_260101040',
    name: 'Nightly restock',
    description: 'Moves stock to the line every night before first shift.',
    productCode: '41',
    group: 'Shared',
    lifecycle: 'shared',
  },
  {
    componentId: 'schedule',
    udoType: 'SCHEDULE',
    omwObjectName: 'SCH_260101041',
    name: 'Nightly restock',
    description: 'Secondary plant schedule sharing the same display name.',
    productCode: '41',
    group: 'Shared',
    lifecycle: 'shared',
  },
]

function customClient(options: CustomOrchOptions = {}): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    async listComponentTree(componentId) {
      if (componentId === 'schedule' && options.schedules !== undefined) {
        return options.schedules
      }
      return base.listComponentTree(componentId)
    },
    async getSingleUdo(udoType, id) {
      const single = await base.getSingleUdo(udoType, id)
      if (id !== 'ORCH_260101001') {
        return single
      }
      return {
        ...single,
        lifecycle: options.lifecycle ?? 'reserved',
        metaData: { ...single.metaData, ...options.extraMeta },
      }
    },
  }
}

async function mountStudio(options: CustomOrchOptions = {}) {
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
  const savedSnapshots: Readonly<Record<string, unknown>>[] = []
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
  root.render(
    <OrchestratorStudio studioClient={customClient(options)} studioWriteClient={writeClient} />,
  )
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
  const controlForLabel = <T extends HTMLElement>(labelText: string, scope: ParentNode) =>
    Array.from(scope.querySelectorAll<HTMLLabelElement>('label'))
      .filter((l) => l.textContent?.trim() === labelText)
      .map((l) => {
        const targetId = l.getAttribute('for')
        return targetId ? scope.querySelector<T>(`#${CSS.escape(targetId)}`) : null
      })
      .find((el): el is T => el !== null)
  const groupButton = (groupLabel: string, optionText: string, scope: ParentNode) => {
    const group = scope.querySelector<HTMLElement>(`[role="group"][aria-label="${groupLabel}"]`)
    return group
      ? Array.from(group.querySelectorAll<HTMLButtonElement>('button')).find(
          (b) => b.textContent?.trim() === optionText,
        )
      : undefined
  }

  async function press(el: HTMLElement | null | undefined, waitMs = 25) {
    expect(el).toBeTruthy()
    el!.click()
    await settle(waitMs)
  }

  async function typeValue(input: HTMLInputElement | undefined, value: string, waitMs = 25) {
    expect(input).toBeTruthy()
    input!.value = value
    input!.dispatchEvent(new Event('input', { bubbles: true }))
    await settle(waitMs)
  }

  async function filter(query: string) {
    const input = container.querySelector<HTMLInputElement>('#orch-inspector-filter')!
    input.value = query
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
  }

  async function saveToStudio(): Promise<Readonly<Record<string, unknown>>> {
    const before = savedSnapshots.length
    await press(button('Lifecycle and publishing', container))
    await press(button('Save to SANDBOX', container))
    await press(button('Close', container))
    expect(savedSnapshots.length).toBe(before + 1)
    return savedSnapshots[savedSnapshots.length - 1]!
  }

  return {
    container,
    aside,
    button,
    sectionHeaders,
    section,
    sectionBody,
    controlForLabel,
    groupButton,
    press,
    typeValue,
    filter,
    settle,
    saveToStudio,
    liveStatus: () => aside().querySelector<HTMLElement>('[aria-live="polite"]'),
  }
}

describe('op1-a1b-2 Start Run options and Schedule sections', () => {
  it('AT1: toggles Stateful, conditionally reveals requireStepId and read-only Stateful version, updates header summary, and hides them when off', async () => {
    const ui = await mountStudio({
      lifecycle: 'reserved',
      extraMeta: {
        stateful: false,
        statefulVersion: '3',
        publicStatefulVersion: '1',
      },
    })

    const runHeader = ui.section('Run options')
    expect(runHeader).toBeDefined()
    expect(runHeader?.textContent?.trim()).toBe('Run options')

    await ui.press(runHeader)
    const body = () => ui.sectionBody('Run options')!
    expect(body()).not.toBeNull()
    expect(body().textContent).toContain(
      'Lets this orchestration pause and resume later. Required for Pause steps',
    )
    expect(ui.controlForLabel('Require a step ID to resume', body())).toBeUndefined()
    expect(body().textContent).not.toContain('Stateful version')

    // Turn Stateful on: conditional controls appear and header summary includes Stateful.
    await ui.press(ui.controlForLabel<HTMLButtonElement>('Stateful', body()))
    expect(ui.section('Run options')?.textContent).toContain('Stateful')
    const reqStepSwitch = ui.controlForLabel<HTMLButtonElement>(
      'Require a step ID to resume',
      body(),
    )
    expect(reqStepSwitch).toBeTruthy()
    expect(body().textContent).toContain('Stateful version')
    expect(body().textContent).toContain('3')
    expect(body().textContent).toContain('1')
    expect(ui.controlForLabel('Stateful version', body())).toBeUndefined()

    await ui.press(reqStepSwitch)
    // Undo reverts requireStepId; Redo restores it cleanly before saving.
    await ui.press(ui.button('Undo', ui.container))
    expect(
      ui
        .controlForLabel<HTMLButtonElement>('Require a step ID to resume', body())
        ?.getAttribute('aria-checked'),
    ).toBe('false')
    await ui.press(ui.button('Redo', ui.container))
    expect(
      ui
        .controlForLabel<HTMLButtonElement>('Require a step ID to resume', body())
        ?.getAttribute('aria-checked'),
    ).toBe('true')

    const savedOn = await ui.saveToStudio()
    expect(savedOn['stateful']).toBe(true)
    expect(savedOn['requireStepId']).toBe(true)
    expect(Object.hasOwn(savedOn, 'jobQueue')).toBe(false)
    expect(Object.hasOwn(savedOn, 'monitoringLevel')).toBe(false)

    // Turn Stateful back off: requireStepId and Stateful version hide again.
    await ui.press(ui.controlForLabel<HTMLButtonElement>('Stateful', body()))
    expect(ui.section('Run options')?.textContent).not.toContain('Stateful')
    expect(ui.controlForLabel('Require a step ID to resume', body())).toBeUndefined()
    expect(body().textContent).not.toContain('Stateful version')
    const savedOff = await ui.saveToStudio()
    expect(savedOff['stateful']).toBe(false)
  })

  it('AT2: patches monitorOnStart, Environments, and Users via WirePatch and never writes jobQueue or monitoringLevel', async () => {
    const ui = await mountStudio({ lifecycle: 'reserved' })
    await ui.press(ui.section('Run options'))
    const body = () => ui.sectionBody('Run options')!

    // Toggle monitorOnStart on.
    await ui.press(
      ui.controlForLabel<HTMLButtonElement>('Start monitoring as soon as this is saved', body()),
    )
    expect(ui.section('Run options')?.textContent).toContain('Monitored')

    // Switch Environments to Chosen, check SANDBOX, add JPD920, then uncheck SANDBOX.
    await ui.press(ui.groupButton('Environments', 'Chosen', body()))
    const envCheckbox = (name: string) =>
      Array.from(body().querySelectorAll<HTMLLabelElement>('label'))
        .find((l) => l.textContent?.trim() === name)
        ?.querySelector<HTMLInputElement>('input[type="checkbox"]')
    await ui.press(envCheckbox('SANDBOX'))
    await ui.typeValue(ui.controlForLabel<HTMLInputElement>('Environment', body()), 'JPD920')
    await ui.press(ui.button('Add environment', body()))
    expect(envCheckbox('JPD920')?.checked).toBe(true)
    await ui.press(envCheckbox('SANDBOX'))

    // Switch Users to Chosen, add JDE and OPS_USER, then remove JDE.
    await ui.press(ui.groupButton('Users', 'Chosen', body()))
    await ui.typeValue(ui.controlForLabel<HTMLInputElement>('User', body()), 'JDE')
    await ui.press(ui.button('Add user', body()))
    await ui.typeValue(ui.controlForLabel<HTMLInputElement>('User', body()), 'OPS_USER')
    await ui.press(ui.button('Add user', body()))
    const removeUserButtons = body().querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Remove user"]',
    )
    expect(removeUserButtons).toHaveLength(2)
    await ui.press(removeUserButtons[0])

    const saved = await ui.saveToStudio()
    expect(saved['monitorOnStart']).toBe(true)
    expect(saved['monitorAllEnvironments']).toBe(false)
    expect(saved['monitorEnvironments']).toEqual(['JPD920'])
    expect(saved['monitorAllUsers']).toBe(false)
    expect(saved['monitorUsers']).toEqual(['OPS_USER'])
    expect(Object.hasOwn(saved, 'jobQueue')).toBe(false)
    expect(Object.hasOwn(saved, 'monitoringLevel')).toBe(false)
    expect(Object.hasOwn(saved, 'scheduleInput')).toBe(false)
  })

  it('AT3: shows always-visible Schedule banner, selects without name deduplication, opens/removes schedule, and enforces read-only', async () => {
    const ui = await mountStudio({
      lifecycle: 'reserved',
      schedules: DUPLICATE_NAME_SCHEDULES,
    })

    const schedHeader = ui.section('Schedule')
    expect(schedHeader).toBeDefined()
    expect(schedHeader?.textContent?.trim()).toBe('Schedule')

    await ui.press(schedHeader)
    const body = () => ui.sectionBody('Schedule')!
    expect(body().textContent).toContain('Attaching a schedule does not start a job')
    expect(body().textContent).toContain('Start and stop scheduled jobs in Scheduler')
    expect(ui.button('Open schedule', body())).toBeUndefined()
    expect(ui.button('Remove schedule', body())).toBeUndefined()

    // Focus Schedule LookupField to load schedules via listComponentTree('schedule').
    const lookupInput = ui.controlForLabel<HTMLInputElement>('Schedule', body())!
    expect(lookupInput).toBeTruthy()
    lookupInput.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await ui.settle(220)

    const options = Array.from(body().querySelectorAll<HTMLElement>('[role="option"]'))
    expect(options).toHaveLength(2)
    expect(options.map((o) => o.textContent)).toEqual([
      'Nightly restockSCH_260101040',
      'Nightly restockSCH_260101041',
    ])

    // Select the first schedule (SCH_260101040).
    await ui.press(options[0])
    expect(ui.section('Schedule')?.textContent).toContain('Nightly restock')
    expect(ui.button('Open schedule', body())).toBeDefined()
    expect(ui.button('Remove schedule', body())).toBeDefined()

    const savedAttached = await ui.saveToStudio()
    expect(savedAttached['scheduleUDOName']).toBe('SCH_260101040')
    expect(savedAttached['scheduleName']).toBe('Nightly restock')
    expect(Object.hasOwn(savedAttached, 'scheduleInput')).toBe(false)

    // Remove schedule clears both keys and hides Open/Remove buttons.
    await ui.press(ui.button('Remove schedule', body()))
    expect(ui.section('Schedule')?.textContent?.trim()).toBe('Schedule')
    expect(ui.button('Open schedule', body())).toBeUndefined()
    expect(ui.button('Remove schedule', body())).toBeUndefined()

    const savedRemoved = await ui.saveToStudio()
    expect(savedRemoved['scheduleUDOName']).toBeUndefined()
    expect(savedRemoved['scheduleName']).toBeUndefined()

    // Re-attach and press Open schedule to navigate to the schedule UDO.
    const lookupAgain = ui.controlForLabel<HTMLInputElement>('Schedule', body())!
    lookupAgain.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await ui.settle(220)
    await ui.press(body().querySelector<HTMLElement>('[role="option"]'))
    await ui.press(ui.button('Open schedule', body()), 50)
    expect(ui.container.textContent).toContain('SCH_260101040')
    expect(
      ui.container.querySelector('[role="group"][aria-label="Identity"]')?.textContent,
    ).toContain('SCH_260101040')

    // Read-only (shared) mode hides Remove schedule and disables edit controls.
    root?.dispose()
    const ro = await mountStudio({
      lifecycle: 'shared',
      extraMeta: {
        stateful: true,
        requireStepId: true,
        monitorOnStart: true,
        monitorAllEnvironments: false,
        monitorEnvironments: ['JPD920'],
        monitorAllUsers: false,
        monitorUsers: ['JDE'],
        scheduleUDOName: 'SCH_260101040',
        scheduleName: 'Nightly restock',
      },
    })
    await ro.press(ro.section('Schedule'))
    const roSched = ro.sectionBody('Schedule')!
    expect(roSched.textContent).toContain('Attaching a schedule does not start a job')
    expect(ro.button('Remove schedule', roSched)).toBeUndefined()
    expect(ro.controlForLabel<HTMLInputElement>('Schedule', roSched)?.disabled).toBe(true)

    await ro.press(ro.section('Run options'))
    const roRun = ro.sectionBody('Run options')!
    for (const el of roRun.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
      'input, [role="switch"], [role="group"] button',
    )) {
      expect(el.disabled).toBe(true)
    }
    expect(ro.button('Add environment', roRun)).toBeUndefined()
    expect(ro.button('Add user', roRun)).toBeUndefined()
    expect(roRun.querySelector('button[aria-label="Remove user"]')).toBeNull()

    // Empty schedule lookup shows role/environment empty hint per §1.6.
    root?.dispose()
    const emptySched = await mountStudio({
      lifecycle: 'reserved',
      schedules: [],
      extraMeta: { jobQueue: 'QBATCH' },
    })
    expect(emptySched.section('Run options')?.textContent).toContain('Queued')
    await emptySched.press(emptySched.section('Schedule'))
    const emptyBody = () => emptySched.sectionBody('Schedule')!
    emptySched
      .controlForLabel<HTMLInputElement>('Schedule', emptyBody())!
      .dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await emptySched.settle(220)
    expect(emptyBody().textContent).toContain('No schedules found for your role in SANDBOX')
  })

  it('AT4: renders all 7 Start sections in §3 order and filters Run options and Schedule with mark highlights and live match counts', async () => {
    const ui = await mountStudio({
      lifecycle: 'reserved',
      extraMeta: {
        stateful: true,
        statefulVersion: '3',
        monitorOnStart: true,
        scheduleUDOName: 'SCH_260101040',
        scheduleName: 'Nightly restock',
      },
    })

    const sectionTitles = ui
      .sectionHeaders()
      .map((btn) => btn.querySelectorAll('span')[0]?.textContent?.trim())
    expect(sectionTitles).toEqual([
      'Inputs',
      'Files',
      'Variables',
      'System values',
      'Values from steps',
      'Run options',
      'Schedule',
      "Can't be changed in Rondo. Saved to JD Edwards as it is.",
    ])

    for (const [query, expectedSection, expectedMark] of [
      ['stateful', 'Run options', 'stateful'],
      ['monitorOnStart', 'Run options', 'monitorOnStart'],
      ['scheduleUDOName', 'Schedule', 'scheduleUDOName'],
      ['Attaching a schedule', 'Schedule', 'Attaching a schedule'],
    ] as const) {
      await ui.filter(query)
      expect(ui.section(expectedSection)?.getAttribute('aria-expanded'), query).toBe('true')
      expect(ui.section('Inputs'), query).toBeUndefined()
      expect(ui.section('Files'), query).toBeUndefined()
      expect(ui.section('Variables'), query).toBeUndefined()
      expect(ui.section('System values'), query).toBeUndefined()
      expect(ui.section('Values from steps'), query).toBeUndefined()
      expect(ui.liveStatus()?.textContent, query).toMatch(/^\d+ match(?:es)?$/)
      const marks = Array.from(ui.aside().querySelectorAll('mark')).map((m) =>
        m.textContent?.toLowerCase(),
      )
      expect(marks, query).toContain(expectedMark.toLowerCase())
    }
  })
})
