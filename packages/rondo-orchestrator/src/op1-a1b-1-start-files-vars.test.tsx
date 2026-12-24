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
  readonly fileInput?: Record<string, unknown>
  readonly variableTypes?: readonly Record<string, unknown>[]
}

function customClient(options: CustomOrchOptions = {}): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    async getSingleUdo(udoType, id) {
      const single = await base.getSingleUdo(udoType, id)
      if (id !== 'ORCH_260101001') {
        return single
      }
      const nextMeta: Record<string, unknown> = { ...single.metaData }
      if (options.fileInput !== undefined) {
        nextMeta['fileInput'] = options.fileInput
      }
      if (options.variableTypes !== undefined) {
        nextMeta['variableTypes'] = options.variableTypes
      }
      return {
        ...single,
        lifecycle: options.lifecycle ?? 'reserved',
        metaData: nextMeta,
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
  async function settle() {
    await new Promise((resolve) => setTimeout(resolve, 25))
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

  async function press(el: HTMLElement | null | undefined) {
    expect(el).toBeTruthy()
    el!.click()
    await settle()
  }

  async function typeValue(input: HTMLInputElement | undefined, value: string) {
    expect(input).toBeTruthy()
    input!.value = value
    input!.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
  }

  async function chooseSelect(select: HTMLSelectElement | undefined, value: string) {
    expect(select).toBeTruthy()
    select!.value = value
    select!.dispatchEvent(new Event('change', { bubbles: true }))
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
    controlForLabel,
    press,
    typeValue,
    chooseSelect,
    filter,
    saveToStudio,
    liveStatus: () => aside().querySelector<HTMLElement>('[aria-live="polite"]'),
  }
}

describe('op1-a1b-1 Start Files and Variables sections', () => {
  it('AT1: patches verified fileInput fields via WirePatch, supports undo/redo, and never writes unverified keys', async () => {
    const ui = await mountStudio({ lifecycle: 'reserved' })
    const filesHeader = ui.section('Files')
    expect(filesHeader).toBeDefined()
    expect(filesHeader?.textContent?.trim()).toBe('Files')

    await ui.press(filesHeader)
    const body = ui.sectionBody('Files')!
    expect(body).not.toBeNull()
    expect(body.textContent).toContain('Leaves uploaded files on the server after the run')

    await ui.press(ui.controlForLabel<HTMLButtonElement>('Overwrite existing files', body))
    await ui.press(ui.controlForLabel<HTMLButtonElement>('Keep temporary files', body))
    await ui.press(ui.controlForLabel<HTMLButtonElement>('Files are required', body))
    await ui.typeValue(ui.controlForLabel<HTMLInputElement>('Array name', body), 'UploadedFiles')
    await ui.chooseSelect(ui.controlForLabel<HTMLSelectElement>('Content type', body), 'text/csv')

    expect(ui.section('Files')?.textContent).toContain('Files required')

    // Undo reverts the last edit (arrayContentType); Redo restores it cleanly before saving.
    await ui.press(ui.button('Undo', ui.container))
    expect(
      ui.controlForLabel<HTMLSelectElement>('Content type', ui.sectionBody('Files')!)?.value,
    ).toBe('')
    await ui.press(ui.button('Redo', ui.container))
    expect(
      ui.controlForLabel<HTMLSelectElement>('Content type', ui.sectionBody('Files')!)?.value,
    ).toBe('text/csv')

    const saved = await ui.saveToStudio()
    const fileInput = saved['fileInput'] as Record<string, unknown>
    expect(fileInput).toEqual({
      overwriteFile: true,
      keepTempFiles: true,
      fileInputsRequired: true,
      arrayName: 'UploadedFiles',
      arrayContentType: 'text/csv',
    })
    for (const gatedKey of [
      'acceptingFiles',
      'fileProcessing',
      'arrayProcessing',
      'fileNameOverride',
    ]) {
      expect(Object.hasOwn(fileInput, gatedKey)).toBe(false)
    }

    // Subsequent edit undone is omitted from the next serialized snapshot as well.
    await ui.chooseSelect(
      ui.controlForLabel<HTMLSelectElement>('Content type', ui.sectionBody('Files')!),
      'application/pdf',
    )
    await ui.press(ui.button('Undo', ui.container))
    expect(
      ui.controlForLabel<HTMLSelectElement>('Content type', ui.sectionBody('Files')!)?.value,
    ).toBe('text/csv')
    const afterUndoSave = await ui.saveToStudio()
    expect((afterUndoSave['fileInput'] as Record<string, unknown>)['arrayContentType']).toBe(
      'text/csv',
    )
  })

  it('AT2: adds, edits, and removes fileList[] entries with required hints, empty state, and read-only enforcement', async () => {
    const ui = await mountStudio({ lifecycle: 'reserved' })
    await ui.press(ui.section('Files'))
    const body = () => ui.sectionBody('Files')!

    expect(body().textContent).toContain('No files described yet')

    await ui.press(ui.button('Add file', body()))
    const editor = () => body().querySelector<HTMLElement>('[id$="-editor"]:not([hidden])')!
    expect(editor()).toBeTruthy()
    expect(editor().textContent).toContain('Use * to match any characters, for example *.csv')
    expect(editor().textContent).toContain('A variable later steps can read')

    await ui.typeValue(ui.controlForLabel<HTMLInputElement>('File name pattern', editor()), '*.csv')
    await ui.chooseSelect(
      ui.controlForLabel<HTMLSelectElement>('Content type', editor()),
      'text/csv',
    )
    await ui.typeValue(
      ui.controlForLabel<HTMLInputElement>('Save the file name to', editor()),
      'InvoiceFile',
    )
    await ui.press(ui.controlForLabel<HTMLButtonElement>('Required', editor()))

    const rowBtn = body().querySelector<HTMLButtonElement>('[data-inspector-row] > button')!
    expect(rowBtn.textContent).toContain('*.csv')
    expect(rowBtn.textContent).toContain('text/csv')
    expect(rowBtn.textContent).toContain('Required')
    expect(ui.section('Files')?.textContent).toContain('Files required')

    const saved = await ui.saveToStudio()
    const fileInput = saved['fileInput'] as Record<string, unknown>
    expect(fileInput['fileList']).toEqual([
      {
        fileNamePattern: '*.csv',
        contentType: 'text/csv',
        variableName: 'InvoiceFile',
        required: true,
      },
    ])
    expect(
      Object.hasOwn((fileInput['fileList'] as Record<string, unknown>[])[0]!, 'fileNameOverride'),
    ).toBe(false)

    // Removing the file clears fileList[] and shows empty state.
    await ui.press(body().querySelector<HTMLButtonElement>('button[aria-label="Remove file"]'))
    expect(body().textContent).toContain('No files described yet')
    const afterRemove = await ui.saveToStudio()
    expect((afterRemove['fileInput'] as Record<string, unknown>)['fileList']).toEqual([])

    // Read-only (shared) mode disables all controls and omits Add/Remove buttons.
    root?.dispose()
    const ro = await mountStudio({
      lifecycle: 'shared',
      fileInput: {
        overwriteFile: true,
        keepTempFiles: false,
        arrayName: 'BatchFiles',
        arrayContentType: 'application/pdf',
        fileInputsRequired: true,
        fileList: [
          {
            fileNamePattern: '*.pdf',
            contentType: 'application/pdf',
            variableName: 'PdfVar',
            required: true,
          },
        ],
      },
    })
    await ro.press(ro.section('Files'))
    const roBody = () => ro.sectionBody('Files')!
    await ro.press(roBody().querySelector<HTMLButtonElement>('[data-inspector-row] > button'))
    expect(ro.button('Add file', roBody())).toBeUndefined()
    expect(roBody().querySelector('button[aria-label="Remove file"]')).toBeNull()
    for (const el of roBody().querySelectorAll<
      HTMLInputElement | HTMLSelectElement | HTMLButtonElement
    >('input, select, [role="switch"]')) {
      expect(el.disabled).toBe(true)
    }
  })

  it('AT3: renders Variables strictly read-only with kept-as-saved notice, non-zero summary, and empty state', async () => {
    const ui = await mountStudio({
      lifecycle: 'reserved',
      variableTypes: [
        { name: 'OrderStatus', type: 'String', defaultValue: 'OPEN' },
        { name: 'RetryLimit', type: 'Numeric', defaultValue: '3' },
      ],
    })

    const varsHeader = ui.section('Variables')
    expect(varsHeader).toBeDefined()
    expect(varsHeader?.textContent).toContain('2 variables')

    await ui.press(varsHeader)
    const body = ui.sectionBody('Variables')!
    expect(body).not.toBeNull()
    expect(body.textContent).toContain('kept as saved')
    expect(body.textContent).toContain('OrderStatus')
    expect(body.textContent).toContain('Text')
    expect(body.textContent).toContain('OPEN')
    expect(body.textContent).toContain('RetryLimit')
    expect(body.textContent).toContain('Number')
    expect(body.textContent).toContain('3')
    expect(ui.button('Add variable', body)).toBeUndefined()
    expect(body.querySelector('button[aria-label*="Remove"]')).toBeNull()
    expect(
      body.querySelectorAll('input, select, textarea, button, [role="switch"], [contenteditable]'),
    ).toHaveLength(0)

    // Empty orchestration has no count in Variables header and displays empty copy.
    root?.dispose()
    const emptyUi = await mountStudio({ lifecycle: 'reserved' })
    const emptyHeader = emptyUi.section('Variables')
    expect(emptyHeader).toBeDefined()
    expect(emptyHeader?.textContent?.trim()).toBe('Variables')
    await emptyUi.press(emptyHeader)
    const emptyBody = emptyUi.sectionBody('Variables')!
    expect(emptyBody.textContent).toContain('No variables yet')
    expect(emptyUi.button('Add variable', emptyBody)).toBeUndefined()
    expect(emptyBody.querySelector('button[aria-label*="Remove"]')).toBeNull()
  })

  it('AT4: renders Start sections in §3 order and filters Files and Variables with mark highlights and live match counts', async () => {
    const ui = await mountStudio({
      lifecycle: 'reserved',
      fileInput: {
        overwriteFile: false,
        fileList: [
          {
            fileNamePattern: '*.csv',
            contentType: 'text/csv',
            variableName: 'InvoiceCsv',
            required: false,
          },
        ],
      },
      variableTypes: [{ name: 'OrderStatus', type: 'String', defaultValue: 'OPEN' }],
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
      ['overwrite', 'Files', 'overwrite'],
      ['fileNamePattern', 'Files', 'fileNamePattern'],
      ['fileList', 'Files', 'fileList'],
      ['variableTypes', 'Variables', 'variableTypes'],
      ['*.csv', 'Files', '*.csv'],
      ['OrderStatus', 'Variables', 'OrderStatus'],
    ] as const) {
      await ui.filter(query)
      expect(ui.section(expectedSection)?.getAttribute('aria-expanded'), query).toBe('true')
      expect(ui.section('Inputs'), query).toBeUndefined()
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
