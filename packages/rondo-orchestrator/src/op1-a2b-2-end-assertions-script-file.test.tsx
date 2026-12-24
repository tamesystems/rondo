// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { installTestWebLocks } from './test/web-locks.ts'

import type { EnterpriseOne } from '@tamesystems/rondo-host'

import { parseScriptRuntimeAvailability, renderScriptRuntimeNotice } from './end-extra-sections.tsx'
import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  serializeOrchestrationMetadata,
  UNVERIFIED_WIRE_SPELLINGS,
  type StudioReadClient,
  type StudioWriteClient,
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
  vi.restoreAllMocks()
})

function baseMetaData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'ORCH_EndExtra',
    description: 'End Assertions, Output script, and File output fixture',
    productCode: '41',
    inputTypes: [{ name: 'BranchPlant', type: 'String', required: true }],
    orchestrationSteps: [
      {
        stepId: 1,
        name: 'LookupOrder',
        omwObjectName: 'SREQ_260101010',
        type: 'ServiceRequest',
        subType: 'FORM_REQUEST',
        outputMappings: {
          formOutputMappings: [
            {
              formIndex: 0,
              name: 'W4210A',
              outputMappings: [{ id: 'F4201.DOCO', name: 'OrderNumber', type: 'Numeric' }],
            },
          ],
        },
      },
    ],
    ...overrides,
  }
}

interface MountOptions {
  readonly lifecycle?: 'reserved' | 'shared'
  readonly metaData?: Record<string, unknown>
  readonly enterpriseOne?: EnterpriseOne
}

function customClient(options: MountOptions = {}): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    async getSingleUdo(udoType, id) {
      const single = await base.getSingleUdo(udoType, id)
      if (id !== 'ORCH_260101001') {
        return single
      }
      return {
        ...single,
        lifecycle: options.lifecycle ?? 'reserved',
        metaData: options.metaData ?? baseMetaData(),
      }
    },
  }
}

function makeEnterpriseOne(capabilities?: EnterpriseOne['client']['capabilities']): EnterpriseOne {
  return {
    user: { userId: 'JDE_DEV', environment: 'JDV920' },
    targetIdentity: 'ais:https://dv.example.invalid/jderest',
    client: {
      invoke: async () => ({ jde__status: 'SUCCESS' }),
      supportsDispatchBarrier: true,
      ...(capabilities === undefined ? {} : { capabilities }),
    },
  }
}

async function mountEnd(options: MountOptions = {}) {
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
  const renderStudio = (next: MountOptions) => {
    root!.render(
      <OrchestratorStudio
        studioClient={customClient(next)}
        studioWriteClient={writeClient}
        enterpriseOne={next.enterpriseOne}
      />,
    )
    root!.flush()
  }
  renderStudio(options)

  async function settle() {
    await new Promise((resolve) => setTimeout(resolve, 25))
    root?.flush()
  }
  await settle()

  const endBtn = container.querySelector<HTMLButtonElement>('[data-flow-node="end"] button')!
  expect(endBtn).not.toBeNull()
  endBtn.click()
  await settle()

  const aside = () =>
    container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')!
  const allButtons = (scope: ParentNode = aside()) =>
    Array.from(scope.querySelectorAll<HTMLButtonElement>('button'))
  const button = (label: string, scope: ParentNode = aside()) =>
    allButtons(scope).find(
      (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
    )
  const sectionHeaders = () =>
    allButtons(aside()).filter((b) => b.getAttribute('aria-controls')?.endsWith('-body'))
  const section = (title: string) =>
    sectionHeaders().find((b) =>
      Array.from(b.querySelectorAll('span')).some((s) => s.textContent === title),
    )
  const sectionBody = (title: string) => {
    const id = section(title)?.getAttribute('aria-controls')
    return id ? aside().querySelector<HTMLElement>(`#${CSS.escape(id)}`) : null
  }

  async function press(el: HTMLElement | null | undefined) {
    expect(el).toBeTruthy()
    el!.click()
    await settle()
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
    press,
    filter,
    saveToStudio,
    settle,
    renderStudio,
    liveStatus: () => aside().querySelector<HTMLElement>('[aria-live="polite"]'),
  }
}

function assertNoNewGatedKeys(
  saved: Readonly<Record<string, unknown>>,
  initial: Readonly<Record<string, unknown>>,
) {
  const gatedRoots = new Set(
    UNVERIFIED_WIRE_SPELLINGS.filter((s) => s.componentId === 'orchestration').map(
      (s) => s.wirePaths[0]?.split('.')[0]?.replace('[]', '') ?? '',
    ),
  )
  for (const key of ['assertions', 'groovyOutputScript', 'scriptLanguage', 'outputScript']) {
    if (!Object.hasOwn(initial, key)) {
      expect(Object.hasOwn(saved, key), key).toBe(false)
    }
  }
  expect(gatedRoots.has('assertions')).toBe(true)
  if (!Object.hasOwn(initial, 'fileOutput')) {
    expect(Object.hasOwn(saved, 'fileOutput'), 'fileOutput').toBe(false)
  }
}

describe('op1-a2b-2 End Node Inspector Assertions, Output script, and File output', () => {
  it('AT1: renders saved assertions read-only with required hint, kept-as-saved line, non-zero header count (empty when 0), and no Add/edit/remove buttons', async () => {
    const savedAssertions = [
      { output: 'OrderNumber', operator: 'is greater than', expected: '0', enabled: true },
      { output: 'Status', operator: 'equals', expected: 'OK', enabled: false },
    ]
    const ui = await mountEnd({
      metaData: baseMetaData({ assertions: savedAssertions }),
    })

    const header = ui.section('Assertions')
    expect(header).toBeDefined()
    expect(header!.textContent).toContain('2 assertions')

    await ui.press(header)
    const body = ui.sectionBody('Assertions')!
    expect(body).not.toBeNull()

    const text = body.textContent ?? ''
    expect(text).toContain(
      'Checks the response when this orchestration is tested. A failed assertion marks the test as failed',
    )
    expect(text).toContain(
      "Edit this in Oracle's Orchestrator Studio. Rondo saves it back unchanged.",
    )
    expect(text).toContain('OrderNumber is greater than 0')
    expect(text).toContain('Status equals OK')

    // Strictly read-only: no Add assertion button, no edit/remove buttons, no form controls.
    expect(body.querySelectorAll('button')).toHaveLength(0)
    expect(body.querySelectorAll('input, select, textarea, [role="switch"]')).toHaveLength(0)
    expect(text).not.toContain('Add assertion')

    // Empty assertions list leaves header summary empty and still renders no Add button.
    root?.dispose()
    const empty = await mountEnd({ metaData: baseMetaData() })
    const emptyHeader = empty.section('Assertions')
    expect(emptyHeader).toBeDefined()
    expect(emptyHeader!.textContent!.trim()).toBe('Assertions')
    await empty.press(emptyHeader)
    const emptyBody = empty.sectionBody('Assertions')!
    expect(emptyBody.textContent).toContain(
      "Edit this in Oracle's Orchestrator Studio. Rondo saves it back unchanged.",
    )
    expect(emptyBody.querySelectorAll('button')).toHaveLength(0)

    const saved = await empty.saveToStudio()
    assertNoNewGatedKeys(saved, baseMetaData())
  })

  it('AT2: shows Groovy not installed warning banner naming JRuby from capabilities(), renders script read-only with language header summary, and shows info banner when capabilities() is unavailable or rejects', async () => {
    const capsSpy = vi.fn(async () => ({ capabilities: ['jruby'] }))
    const initialMeta = baseMetaData({
      scriptLanguage: 'groovy',
      groovyOutputScript: 'returnMap.put("OrderNumber", inputMap.get("OrderNumber"))',
    })
    const ui = await mountEnd({
      metaData: initialMeta,
      enterpriseOne: makeEnterpriseOne(capsSpy),
    })

    // Capabilities fetched once per connection scope.
    expect(capsSpy).toHaveBeenCalledTimes(1)

    const header = ui.section('Output script')
    expect(header).toBeDefined()
    expect(header!.textContent).toContain('Groovy')

    await ui.press(header)
    const body = ui.sectionBody('Output script')!
    expect(body).not.toBeNull()

    const banner = body.querySelector('[role="status"]')
    expect(banner).not.toBeNull()
    expect(banner!.textContent).toContain('Groovy is not installed on this server')
    expect(banner!.textContent).toContain('JRuby')
    expect(body.textContent).toContain(
      "Edit this in Oracle's Orchestrator Studio. Rondo saves it back unchanged.",
    )
    expect(body.textContent).not.toMatch(/arrives in a later release/i)
    expect(body.textContent).toContain('returnMap.put("OrderNumber", inputMap.get("OrderNumber"))')
    expect(body.querySelectorAll('textarea, select, input, button')).toHaveLength(0)

    // Installed language clears the warning banner.
    root?.dispose()
    const installedUi = await mountEnd({
      metaData: initialMeta,
      enterpriseOne: makeEnterpriseOne(async () => ({ capabilities: ['groovy', 'jruby'] })),
    })
    await installedUi.press(installedUi.section('Output script'))
    expect(installedUi.sectionBody('Output script')!.textContent).not.toContain(
      'is not installed on this server',
    )
    expect(installedUi.sectionBody('Output script')!.textContent).not.toContain(
      "Couldn't check which script languages this server supports",
    )

    // Unavailable capabilities() shows info banner and writes no unverified keys on empty script.
    root?.dispose()
    const unavail = await mountEnd({ metaData: baseMetaData() })
    expect(unavail.section('Output script')!.textContent!.trim()).toBe('Output script')
    await unavail.press(unavail.section('Output script'))
    expect(unavail.sectionBody('Output script')!.textContent).toContain(
      "Couldn't check which script languages this server supports",
    )
    const saved = await unavail.saveToStudio()
    assertNoNewGatedKeys(saved, baseMetaData())

    // Rejected capabilities() shows info banner cleanly without swallowing error silently.
    root?.dispose()
    const rejected = await mountEnd({
      metaData: initialMeta,
      enterpriseOne: makeEnterpriseOne(async () => {
        throw new Error('defaultconfig unreachable')
      }),
    })
    await rejected.press(rejected.section('Output script'))
    expect(rejected.sectionBody('Output script')!.textContent).toContain(
      "Couldn't check which script languages this server supports",
    )

    // Stale-session safety: switching studioClient discards late capabilities() from previous scope.
    let resolveStaleCaps: ((value: { capabilities: readonly string[] }) => void) | undefined
    root?.dispose()
    const staleUi = await mountEnd({
      metaData: initialMeta,
      enterpriseOne: makeEnterpriseOne(
        () =>
          new Promise((resolve) => {
            resolveStaleCaps = resolve
          }),
      ),
    })
    staleUi.renderStudio({
      metaData: initialMeta,
      enterpriseOne: makeEnterpriseOne(async () => ({ capabilities: ['jruby'] })),
    })
    await staleUi.settle()
    resolveStaleCaps?.({ capabilities: ['groovy'] })
    await staleUi.settle()
    const endBtnAfterSwap = staleUi.container.querySelector<HTMLButtonElement>(
      '[data-flow-node="end"] button',
    )!
    await staleUi.press(endBtnAfterSwap)
    await staleUi.press(staleUi.section('Output script'))
    expect(staleUi.sectionBody('Output script')!.textContent).toContain(
      'Groovy is not installed on this server',
    )

    // Reusable parser & notice helper handle all runtime states cleanly.
    expect(parseScriptRuntimeAvailability(undefined)).toEqual({ status: 'unavailable' })
    expect(parseScriptRuntimeAvailability({ capabilities: ['orchestrator', 'Jython'] })).toEqual({
      status: 'known',
      installed: ['jython'],
    })
    expect(
      renderScriptRuntimeNotice('jython', { status: 'known', installed: ['jython'] }),
    ).toBeNull()
  })

  it('AT3: renders File output header summaries (ZIP / Single file / empty JSON) and read-only mode & file list without writing unverified fileOutput keys', async () => {
    // ZIP mode
    const zipUi = await mountEnd({
      metaData: baseMetaData({
        fileOutput: {
          isZipOutput: true,
          useResponseBytes: false,
          includeJSONOutputFile: true,
          orchOutputFiles: [
            { variable: 'InvoicePdf', useArray: false, arrayName: '' },
            { variable: 'Attachments', useArray: true, arrayName: 'OrderDocs' },
          ],
        },
      }),
    })
    expect(zipUi.section('File output')!.textContent).toContain('ZIP')
    await zipUi.press(zipUi.section('File output'))
    const zipBody = zipUi.sectionBody('File output')!
    expect(zipBody.textContent).toContain('ZIP file')
    expect(zipBody.textContent).toContain('InvoicePdf')
    expect(zipBody.textContent).toContain('Attachments')
    expect(zipBody.textContent).toContain('OrderDocs')
    expect(zipBody.textContent).toContain('Add the JSON outputs to the ZIP')
    expect(zipBody.textContent).toContain(
      "Edit this in Oracle's Orchestrator Studio. Rondo saves it back unchanged.",
    )
    expect(zipBody.textContent).not.toMatch(/arrives in a later release/i)
    expect(
      zipBody.querySelectorAll('button, input, select, textarea, [role="switch"]'),
    ).toHaveLength(0)

    // Single file mode
    root?.dispose()
    const singleUi = await mountEnd({
      metaData: baseMetaData({
        fileOutput: {
          isZipOutput: false,
          useResponseBytes: true,
          includeJSONOutputFile: false,
          orchOutputFiles: [{ variable: 'ReportPdf', useArray: false }],
        },
      }),
    })
    expect(singleUi.section('File output')!.textContent).toContain('Single file')
    await singleUi.press(singleUi.section('File output'))
    const singleBody = singleUi.sectionBody('File output')!
    expect(singleBody.textContent).toContain('Single file')
    expect(singleBody.textContent).toContain('ReportPdf')
    expect(singleBody.textContent).toContain(
      "Edit this in Oracle's Orchestrator Studio. Rondo saves it back unchanged.",
    )
    expect(
      singleBody.querySelectorAll('button, input, select, textarea, [role="switch"]'),
    ).toHaveLength(0)

    // JSON (default / empty) mode writes no unverified fileOutput keys on save
    root?.dispose()
    const jsonUi = await mountEnd({ metaData: baseMetaData() })
    expect(jsonUi.section('File output')!.textContent!.trim()).toBe('File output')
    await jsonUi.press(jsonUi.section('File output'))
    const jsonBody = jsonUi.sectionBody('File output')!
    expect(jsonBody.textContent).toContain('JSON')
    expect(jsonBody.textContent).toContain('Callers receive the outputs as JSON')
    const saved = await jsonUi.saveToStudio()
    assertNoNewGatedKeys(saved, baseMetaData())
  })

  it('AT4: renders all 5 End sections in §4 order and filters assertions, groovyOutputScript, scriptLanguage, fileOutput, and isZipOutput with mark highlights and live match counts', async () => {
    const ui = await mountEnd({
      metaData: baseMetaData({
        assertions: [{ output: 'OrderNumber', operator: 'equals', expected: '100' }],
        scriptLanguage: 'groovy',
        groovyOutputScript: 'return outputMap',
        fileOutput: {
          isZipOutput: true,
          useResponseBytes: false,
          includeJSONOutputFile: false,
          orchOutputFiles: [{ variable: 'PackingSlip', useArray: false }],
        },
      }),
    })

    const titles = ui.sectionHeaders().map((b) => b.querySelector('span')!.textContent)
    expect(titles).toEqual([
      'Outputs',
      'Assertions',
      'Output script',
      'Response messages',
      'File output',
      "Can't be changed in Rondo. Saved to JD Edwards as it is.",
    ])

    const cases: readonly (readonly [string, string])[] = [
      ['assertions', 'Assertions'],
      ['groovyOutputScript', 'Output script'],
      ['scriptLanguage', 'Output script'],
      ['fileOutput', 'File output'],
      ['isZipOutput', 'File output'],
    ]

    for (const [query, expectedSection] of cases) {
      await ui.filter(query)
      expect(ui.section(expectedSection)?.getAttribute('aria-expanded'), query).toBe('true')
      expect(ui.liveStatus()?.textContent, query).toMatch(/^\d+ match(?:es)?$/)
      const body = ui.sectionBody(expectedSection)!
      const marks = Array.from(body.querySelectorAll('mark')).map((m) =>
        m.textContent?.toLowerCase(),
      )
      expect(marks, query).toContain(query.toLowerCase())
    }
  })
})
