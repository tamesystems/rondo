// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { AttachmentEditor } from './attachment-editor.tsx'
import { ComponentEditorPanel, EDITOR_REGISTRY } from './ComponentEditorPanel.tsx'
import { parseComponentDocument } from './component-codecs.ts'
import { ConnectionEditor } from './connection-editor.tsx'
import { ConnectorEditor } from './connector-editor.tsx'
import { CustomRequestEditor } from './custom-request-editor.tsx'
import { DataRequestEditor } from './data-request-editor.tsx'
import { FormRequestEditor } from './form-request-editor.tsx'
import { LogicExtensionEditor } from './LogicExtensionEditor.tsx'
import { MessageEditor } from './message-editor.tsx'
import { RuleEditor } from './rule-editor.tsx'
import { NotificationEditor } from './notification-editor.tsx'
import { ReportEditor } from './report-editor.tsx'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioComponentId, UdoCatalogItem } from './udo-catalog.ts'
import { ScheduleEditor, WatchlistEditor } from './watchlist-schedule-editors.tsx'
import { WidgetEditor } from './widget-editor.tsx'
import {
  isEditableComponentCodecDocument,
  type EditableComponentCodecDocument,
} from './workbench-doc.ts'
import { WorkflowEditor } from './workflow-editor.tsx'
import { CrossReferenceEditor, WhiteListEditor } from './xref-whitelist-editors.tsx'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []

function mount(node: RemixNode) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  root.flush()
  mounted.push({ root, container })
  const settle = async (ms = 20) => {
    await new Promise((r) => setTimeout(r, ms))
    root.flush()
  }
  return { container, settle }
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    root.dispose()
    container.remove()
  }
  document.body.replaceChildren()
})

function findElement(node: unknown, type: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((child) => findElement(child, type)).find(Boolean)
  }
  if (typeof node !== 'object' || node === null) {
    return undefined
  }
  if (Reflect.get(node, 'type') === type) {
    return node
  }
  return findElement(Reflect.get(Reflect.get(node, 'props') ?? {}, 'children'), type)
}

function button(container: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    (b.textContent ?? '').includes(text),
  )
  if (!found) {
    throw new Error(`No button containing "${text}"`)
  }
  return found
}

const SNAPSHOT = {
  name: 'NTF_Alert',
  notificationType: 'WATCHLIST',
  ruleUDOName: 'RULE_HIGH_PRIORITY',
  ruleName: 'High Priority Check',
  scheduleUDOName: 'SCH_HOURLY',
  scheduleName: 'Every 1 hour',
}

const UNKNOWN_METADATA = { description: '', productCode: '', group: '', lifecycle: 'unknown' }

describe('op2-b1b-editor-wire-kit', () => {
  it('AT1: opening a referenced workflow without a product code keeps it blank', async () => {
    const doc = parseComponentDocument(
      'workflow',
      { name: 'WF_Root', omwObjectName: 'WF_ROOT', processName: 'K43APPR', tasks: [] },
      'WF_Root',
    )
    if (!isEditableComponentCodecDocument(doc)) {
      throw new Error('Expected an editable workflow document')
    }
    const onOpenComponent = vi.fn<(item: UdoCatalogItem) => void>()
    const view = mount(
      <ComponentEditorPanel
        doc={doc}
        studioClient={createOfflineStudioClient()}
        omwObjectName="WF_ROOT"
        workflowItems={[
          { omwObjectName: 'WF_CHILD', name: 'WF_Child', status: 'Active', version: '1' },
        ]}
        onOpenComponent={onOpenComponent}
        onChange={() => {}}
        captureEditTicket={() => ({
          sessionId: 1,
          docLoadId: 1,
          family: 'workflow',
          omwObjectName: 'WF_ROOT',
          revision: 0,
        })}
        isEditTicketCurrent={() => true}
        commitComponentEditWithTicket={() => 'applied'}
      />,
    )
    button(view.container, 'Workflow tree').click()
    await view.settle()
    button(view.container, 'WF_Child').click()

    expect(onOpenComponent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        omwObjectName: 'WF_CHILD',
        productCode: '',
        lifecycle: 'unknown',
      }),
    )
  })

  it('AT2: opening a referenced rule or schedule that was never looked up invents no metadata', () => {
    const onOpenComponent = vi.fn<(item: UdoCatalogItem) => void>()
    const view = mount(
      <NotificationEditor
        rawSnapshot={SNAPSHOT}
        onOpenComponent={onOpenComponent}
        onPatchWire={() => {}}
      />,
    )
    button(view.container, 'Open component').click()
    button(view.container, 'Open schedule').click()

    expect(onOpenComponent.mock.calls.map(([item]) => item)).toEqual([
      {
        ...UNKNOWN_METADATA,
        componentId: 'rule',
        udoType: 'RULE',
        omwObjectName: 'RULE_HIGH_PRIORITY',
        name: 'High Priority Check',
      },
      {
        ...UNKNOWN_METADATA,
        componentId: 'schedule',
        udoType: 'SCHEDULE',
        omwObjectName: 'SCH_HOURLY',
        name: 'Every 1 hour',
      },
    ])
  })

  it('AT2: opening a looked-up rule or schedule keeps its catalog metadata', async () => {
    const catalog: Partial<Record<StudioComponentId, UdoCatalogItem>> = {
      rule: {
        componentId: 'rule',
        udoType: 'RULE',
        omwObjectName: 'RULE_HIGH_PRIORITY',
        name: 'High Priority Check',
        description: 'Flags rush orders',
        productCode: '42',
        group: 'Personal',
        lifecycle: 'reserved',
      },
      schedule: {
        componentId: 'schedule',
        udoType: 'SCHEDULE',
        omwObjectName: 'SCH_HOURLY',
        name: 'Every 1 hour',
        description: 'Top of the hour',
        productCode: '00',
        group: 'Pending',
        lifecycle: 'pendingApproval',
      },
    }
    const onOpenComponent = vi.fn<(item: UdoCatalogItem) => void>()
    const view = mount(
      <NotificationEditor
        rawSnapshot={SNAPSHOT}
        onSearchComponents={async (family) => {
          const item = catalog[family]
          return item ? [item] : []
        }}
        onOpenComponent={onOpenComponent}
        onPatchWire={() => {}}
      />,
    )
    for (const id of ['ntf-rule', 'ntf-schedule']) {
      view.container
        .querySelector(`#${id}`)!
        .dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    }
    await view.settle(400)
    button(view.container, 'Open component').click()
    button(view.container, 'Open schedule').click()

    expect(onOpenComponent.mock.calls.map(([item]) => item)).toEqual([
      catalog.rule,
      catalog.schedule,
    ])
  })

  it('AT1: EDITOR_REGISTRY maps every editable kind straight to its dedicated editor', () => {
    const editors = {
      report: ReportEditor,
      attachment_request: AttachmentEditor,
      watchlist_request: WatchlistEditor,
      schedule: ScheduleEditor,
      cross_reference: CrossReferenceEditor,
      whitelist: WhiteListEditor,
      workflow: WorkflowEditor,
      widget: WidgetEditor,
      connection: ConnectionEditor,
      rule: RuleEditor,
      data_request: DataRequestEditor,
      form_request: FormRequestEditor,
      connector: ConnectorEditor,
      custom_request: CustomRequestEditor,
      message: MessageEditor,
      notification: NotificationEditor,
      logic_extension: LogicExtensionEditor,
    } satisfies Record<EditableComponentCodecDocument['kind'], unknown>
    expect(Object.keys(EDITOR_REGISTRY).sort()).toEqual(Object.keys(editors).sort())

    const onPatchWire = vi.fn<() => void>()
    for (const [kind, editor] of Object.entries(editors)) {
      const doc = parseComponentDocument(kind as keyof typeof editors, {}, 'Sample')
      if (!isEditableComponentCodecDocument(doc)) {
        throw new Error(`Expected an editable ${kind} document`)
      }
      const render = Reflect.get(EDITOR_REGISTRY, doc.kind) as (...args: unknown[]) => unknown
      const element = render(doc, { studioClient: createOfflineStudioClient() }, onPatchWire)
      // Logic extensions are wrapped in the shared editor surface and take the whole document.
      expect(
        kind === 'logic_extension' ? findElement(element, editor) : element,
        kind,
      ).toMatchObject({
        type: editor,
        props:
          kind === 'logic_extension'
            ? { doc, onPatchWire }
            : { rawSnapshot: doc.rawSnapshot, readOnly: false, onPatchWire },
      })
    }
  })

  it('AT1: ComponentEditorPanel.tsx dispatches without a switch or a direct renderer', () => {
    const source = readFileSync(resolve(import.meta.dirname, 'ComponentEditorPanel.tsx'), 'utf8')
    expect(source).not.toContain('renderDirectComponentEditor')
    expect(source).not.toMatch(/\bswitch\s*\(/)
  })
})
