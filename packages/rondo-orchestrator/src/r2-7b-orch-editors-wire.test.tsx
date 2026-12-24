// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { Icon, StatusBadge, type IconName } from '@tamesystems/rondo-ui'

import { ConnectorEditor } from './connector-editor.tsx'
import { createOfflineStudioClient } from './core.ts'
import { DataRequestEditor } from './data-request-editor.tsx'
import { renderScriptRuntimeNotice } from './end-extra-sections.tsx'
import { FormRequestEditor } from './form-request-editor.tsx'
import { readFormRequestModel } from './form-request-model.ts'
import { GroovyCodeEditor } from './GroovyCodeEditor.tsx'
import { InsertPalette } from './insert-palette.tsx'
import { KeptAsSavedSection } from './KeptAsSavedSection.tsx'
import { readNotificationEditorModel } from './message-notification-model.ts'
import { NotificationEditor } from './notification-editor.tsx'
import { STEP_OPTIONS } from './step-inspector.tsx'
import { WorkflowEditor } from './workflow-editor.tsx'

// happy-dom cannot parse `@layer` rules Remix inserts for `css()`, so record them to verify layout rules.
const insertedRules: string[] = []
CSSStyleSheet.prototype.insertRule = (rule: string) => {
  insertedRules.push(rule)
  return 0
}
const rulesFor = (el: Element) =>
  insertedRules.filter((rule) => [...el.classList].some((name) => rule.includes(`.${name}`))).join()

const roots: ReturnType<typeof createRoot>[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.replaceChildren()
})

function mount(node: RemixNode): HTMLElement {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  root.render(node)
  root.flush()
  return host
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 25))
const iconPath = (name: IconName) =>
  mount(<Icon name={name} />)
    .querySelector('path')!
    .getAttribute('d')
const hasIcon = (el: Element, name: IconName) =>
  [...el.querySelectorAll('path')].some((path) => path.getAttribute('d') === iconPath(name))
/** The innermost element whose whole text is `text`. */
const labelled = (host: Element, text: string) =>
  [...host.querySelectorAll<HTMLElement>('*')].find(
    (el) => el.childElementCount === 0 && el.textContent === text,
  )
const button = (host: Element, label: string) =>
  [...host.querySelectorAll('button')].find((el) => el.textContent?.trim() === label)

describe('AT1: the visual map has one name', () => {
  it('finds Mappings by "visual map" and never by "wire view"', () => {
    const mappings = STEP_OPTIONS.find((option) => option.id === 'step-mappings')!
    expect(mappings.keywords).toContain('visual map')
    expect(JSON.stringify(STEP_OPTIONS)).not.toContain('wire view')
  })
})

describe('AT3: insert palette effects', () => {
  const effectOf = (host: Element, label: string) => {
    const option = [...host.querySelectorAll('[role="option"]')].find(
      (el) => labelled(el, label) !== undefined,
    )!
    return labelled(option, label)!.nextElementSibling
  }
  const palette = () => mount(<InsertPalette id="t" inline onClose={vi.fn()} onSelect={vi.fn()} />)

  it.each([
    ['Report', 'Runs a UBE'],
    ['Connector', 'Calls out'],
    ['Custom request', 'May write'],
    ['Logic extension', 'May write'],
    ['Orchestration', 'May write'],
    ['Form request', 'Writes'],
    ['Data request', 'Reads'],
  ])('labels %s as "%s"', (label, effect) => {
    expect(effectOf(palette(), label)?.textContent).toBe(effect)
  })

  it.each([
    ['Form request', 'Writes'],
    ['Custom request', 'May write'],
  ])('marks %s as a warning with an alert icon', (label, effect) => {
    const reference = mount(<StatusBadge tone="warning" icon="alert" label={effect} />)
    const badge = effectOf(palette(), label)!
    expect(badge.outerHTML).toBe(reference.innerHTML)
    expect(hasIcon(badge, 'alert')).toBe(true)
  })

  it('keeps Reads neutral, without the alert icon or the warning tint', () => {
    const host = palette()
    const [reads, writes] = [effectOf(host, 'Data request')!, effectOf(host, 'Form request')!]
    expect(hasIcon(reads, 'alert')).toBe(false)
    expect(reads.getAttribute('style')).not.toBe(writes.getAttribute('style'))
    expect(reads.className).not.toBe(writes.className)
  })
})

describe('AT4: preserved and locked fields', () => {
  const notice = "Can't be changed in Rondo. Saved to JD Edwards as it is."

  it('names the preserved-settings section with the plain notice', () => {
    const entries = [
      { key: 'vendorKey', path: 'vendorKey', value: 'keep-me', reason: 'unmodeled' as const },
    ]
    const host = mount(<KeptAsSavedSection entries={entries} />)
    expect(host.querySelector(`[aria-label="${notice}"]`)?.textContent).toBe(`${notice}1 setting`)
    expect(host.textContent).not.toContain('Read-only here')
  })

  it('names the locked Request type beside the Data request mode control with a lock icon', () => {
    const host = mount(
      <DataRequestEditor
        rawSnapshot={{ targetName: 'F41021', dataServiceType: 'BROWSE' }}
        studioClient={createOfflineStudioClient()}
        readOnly={false}
        onPatchWire={vi.fn()}
      />,
    )
    const modeBar = host.querySelector('[data-editor-mode-bar]')!
    const note = labelled(modeBar, "Request type can't be changed in Rondo")
    expect(note).toBeDefined()
    expect(hasIcon(note!.parentElement!, 'lock')).toBe(true)
    expect(modeBar.textContent).not.toContain(notice)
    expect(modeBar.textContent).not.toContain(' · ')
  })

  const connector = () =>
    mount(
      <ConnectorEditor
        rawSnapshot={{
          connectionType: 'ORCH',
          connectionKey: 'LOCAL',
          endpointType: 'ORCH',
          endpointOMWObjectName: 'ORC_TARGET_1',
        }}
        compactSelect={false}
        onPatchWire={vi.fn()}
        onTestConnection={vi.fn()}
      />,
    )

  it('names the locked Connection type and Call type controls in the Connector editor with lock icons', () => {
    const host = connector()
    for (const text of [
      "Connection type can't be changed in Rondo",
      "Call type can't be changed in Rondo",
    ]) {
      const note = labelled(host, text)
      expect(note, text).toBeDefined()
      expect(hasIcon(note!.parentElement!, 'lock'), text).toBe(true)
    }
    expect(host.querySelector('[data-editor-band="mode"]')!.textContent).not.toContain(notice)
    expect(host.querySelector('[data-editor-band="work"]')!.textContent).not.toContain(notice)
  })

  it('bottom-aligns the sign-in switch and Test connection in one row', () => {
    const host = connector()
    const row = button(host, 'Test connection')!.parentElement!
    expect(labelled(row, 'Use connection sign-in')).toBeDefined()
    expect(rulesFor(row)).toMatch(/align-items:\s*end/)
  })
})

describe('AT5: calmer workflow and script wording', () => {
  const workflow = () =>
    mount(
      <WorkflowEditor
        rawSnapshot={{ processName: 'K0801', version: '1', status: 'Active', tasks: [] }}
        lifecycle="shared"
        onPatchWire={vi.fn()}
      />,
    )

  it('right-aligns the workflow actions and colours Deactivate workflow as a danger', () => {
    const deactivate = button(workflow(), 'Deactivate workflow')!
    const row = deactivate.closest('[data-editor-mode-bar] > div > div')!
    expect(rulesFor(row)).toMatch(/margin-inline-start:\s*auto/)
    expect(rulesFor(deactivate.firstElementChild!)).toMatch(/color:\s*var\(--e1-dangerText/)
  })

  it('calls the workflow layout mode Diagram layout', () => {
    const host = workflow()
    expect(button(host, 'Diagram layout')).toBeDefined()
    expect(host.textContent).not.toContain('Graph alignment')
  })

  it('labels the Groovy editor modes Highlighted and Edit', () => {
    const host = mount(<GroovyCodeEditor id="g" mode="rule" value="" onChange={vi.fn()} />)
    const tabs = [...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent?.trim())
    expect(tabs).toEqual(['Highlighted', 'Edit'])
  })

  it('says what to do when script languages could not be checked', () => {
    const host = mount(renderScriptRuntimeNotice('groovy', { status: 'unavailable' }))
    expect(host.textContent).toContain("Couldn't check which script languages this server supports")
    expect(host.textContent).toContain('Connect AIS to check. Groovy is assumed.')
  })
})

describe('AT6: sample data agrees with itself', () => {
  it('gives the sample P4113 Form request a real form action', async () => {
    const client = createOfflineStudioClient()
    const { metaData } = await client.getSingleUdo('SREQ', 'SREQ_260101012')
    expect(readFormRequestModel(metaData).forms[0]?.actions).toHaveLength(1)
    const host = mount(
      <FormRequestEditor
        rawSnapshot={metaData}
        studioClient={client}
        readOnly={false}
        onPatchWire={vi.fn()}
      />,
    )
    await settle()
    expect(host.textContent).toContain('P4113')
    expect(host.textContent).not.toContain('This form runs no actions')
  })

  it('declares the Item input the sample notification subject uses', async () => {
    const { metaData } = await createOfflineStudioClient().getSingleUdo('NTF', 'NTF_260101013')
    const view = readNotificationEditorModel(metaData)
    expect(view.subject).toContain('${Item}')
    expect(view.inputs.map((input) => input.name)).toContain('Item')
    const host = mount(<NotificationEditor rawSnapshot={metaData} onPatchWire={vi.fn()} />)
    expect(host.textContent).not.toContain('This notification takes no inputs')
  })
})
