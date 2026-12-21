import { css, type Handle, type RemixNode } from 'remix/component'

import { color, SelectField, TextAreaField, TextField, typeScale } from '@tamesystems/rondo-ui'

import {
  applyWirePatches,
  extractKeptAsSavedEntries,
  parseComponentDocument,
  type ConnectorDoc,
  type CustomRequestDoc,
  type NotificationDoc,
  type WirePatch,
} from './component-codecs.ts'
import * as P from './component-editor-primitives.tsx'
import { DataRequestEditor } from './data-request-editor.tsx'
import { FormRequestEditor } from './form-request-editor.tsx'
import { GroovyCodeEditor } from './GroovyCodeEditor.tsx'
import { LogicExtensionEditor, type LogicExtensionCommitOutcome } from './LogicExtensionEditor.tsx'
import { RuleEditor } from './rule-editor.tsx'
import type { StudioReadClient } from './studio-client.ts'
import type { StudioComponentId, UdoCatalogItem } from './udo-catalog.ts'
import {
  isEditableComponentCodecDocument,
  type EditableComponentCodecDocument,
  type WorkbenchAsyncTicket,
} from './workbench-doc.ts'

export { isEditableComponentCodecDocument, type EditableComponentCodecDocument }

export interface ComponentEditorPanelProps {
  readonly doc: EditableComponentCodecDocument
  readonly studioClient: StudioReadClient
  readonly onChange: (next: EditableComponentCodecDocument) => void
  readonly captureEditTicket: () => WorkbenchAsyncTicket
  readonly isEditTicketCurrent: (ticket: WorkbenchAsyncTicket) => boolean
  readonly commitComponentEditWithTicket: (
    next: EditableComponentCodecDocument,
    ticket: WorkbenchAsyncTicket,
  ) => LogicExtensionCommitOutcome
  readonly onPatchWire?: ((patches: readonly WirePatch[]) => void) | undefined
  readonly readOnly?: boolean | undefined
  readonly environment?: string | undefined
  readonly scriptRuntimeAvailability?: P.ScriptRuntimeAvailability | undefined
  readonly onSearchComponents?:
    | ((family: StudioComponentId, query: string) => Promise<readonly UdoCatalogItem[]>)
    | undefined
  readonly onOpenComponent?: ((item: UdoCatalogItem) => void) | undefined
}

function renderCustomEditor(
  doc: CustomRequestDoc,
  onChange: (next: EditableComponentCodecDocument) => void,
): RemixNode {
  return (
    <div data-editor-section="" mix={sectionBand}>
      <div mix={cardTitle}>Custom Request ({doc.scriptType?.toUpperCase()})</div>
      <SelectField
        id="codec-custom-type"
        label="Runtime Type"
        value={doc.scriptType ?? ''}
        options={[
          { value: 'groovy', label: 'Groovy Script (AIS JVM)' },
          { value: 'java', label: 'Deployed Java Class' },
        ]}
        onChange={(v) => onChange({ ...doc, scriptType: v === 'java' ? 'java' : 'groovy' })}
      />
      {doc.scriptType === 'java' ? (
        <TextField
          id="codec-custom-class"
          label="Java Class Name"
          value={doc.className ?? ''}
          onChange={(val) => onChange({ ...doc, className: val || undefined })}
        />
      ) : (
        <GroovyCodeEditor
          id="codec-custom-groovy"
          mode="custom_request"
          label="Groovy Script Body"
          value={doc.scriptBody}
          onChange={(scriptBody) => onChange({ ...doc, scriptBody })}
        />
      )}
    </div>
  )
}

function renderConnectorEditor(
  doc: ConnectorDoc,
  onChange: (next: EditableComponentCodecDocument) => void,
): RemixNode {
  return (
    <div data-editor-section="" mix={sectionBand}>
      <div mix={cardTitle}>Connector Configuration</div>
      <div mix={fieldGrid}>
        <TextField
          id="codec-conn-name"
          label="Connection UDO"
          value={doc.connectionName}
          onChange={(connectionName) => onChange({ ...doc, connectionName })}
        />
        <SelectField
          id="codec-conn-method"
          label="HTTP Method"
          value={doc.httpMethod}
          options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => ({ value: m, label: m }))}
          onChange={(httpMethod) => onChange({ ...doc, httpMethod })}
        />
        <TextField
          id="codec-conn-path"
          label="Endpoint Path"
          value={doc.endpointPath}
          onChange={(endpointPath) => onChange({ ...doc, endpointPath })}
        />
      </div>
      <TextAreaField
        id="codec-conn-body"
        label="Body Template"
        rows={4}
        value={doc.bodyTemplate ?? ''}
        onChange={(val) => onChange({ ...doc, bodyTemplate: val || undefined })}
      />
    </div>
  )
}

function renderNotificationEditor(
  doc: NotificationDoc,
  onChange: (next: EditableComponentCodecDocument) => void,
): RemixNode {
  return (
    <div data-editor-section="" mix={sectionBand}>
      <div mix={cardTitle}>Notification / Message Template</div>
      <TextField
        id="codec-ntf-subject"
        label="Subject"
        value={doc.subject}
        onChange={(subject) => onChange({ ...doc, subject })}
      />
      <TextAreaField
        id="codec-ntf-body"
        label="Body"
        rows={4}
        value={doc.body}
        onChange={(body) => onChange({ ...doc, body })}
      />
      <div mix={fieldGrid}>
        <TextField
          id="codec-ntf-app"
          label="Shortcut application"
          hint="For example, P4113"
          value={doc.shortcutApp ?? ''}
          onChange={(val) => onChange({ ...doc, shortcutApp: val || undefined })}
        />
        <TextField
          id="codec-ntf-form"
          label="Shortcut form"
          value={doc.shortcutForm ?? ''}
          onChange={(val) => onChange({ ...doc, shortcutForm: val || undefined })}
        />
      </div>
    </div>
  )
}

function editorNotices(p: ComponentEditorPanelProps): readonly RemixNode[] {
  const { doc } = p
  const isGroovy = doc.kind === 'custom_request' && doc.scriptType !== 'java'
  return [
    isGroovy && p.scriptRuntimeAvailability
      ? P.renderScriptRuntimeNotice('groovy', p.scriptRuntimeAvailability)
      : null,
    p.readOnly ? P.renderEditorReadOnlyBanner({ editable: false, canReserve: false }) : null,
  ]
}

function renderDirectComponentEditor(
  doc: Extract<
    EditableComponentCodecDocument,
    { readonly kind: 'data_request' | 'form_request' | 'rule' }
  >,
  p: ComponentEditorPanelProps,
): RemixNode {
  const { studioClient, onChange, environment, readOnly = false } = p
  const onPatchWire =
    p.onPatchWire ??
    ((patches: readonly WirePatch[]) => {
      const next = parseComponentDocument(
        doc.kind,
        applyWirePatches(doc.rawSnapshot, patches),
        doc.fallbackName ?? doc.name,
      )
      if (isEditableComponentCodecDocument(next)) {
        onChange(next)
      }
    })
  if (doc.kind === 'rule') {
    return (
      <RuleEditor
        rawSnapshot={doc.rawSnapshot}
        readOnly={readOnly}
        scriptRuntimeAvailability={p.scriptRuntimeAvailability}
        onPatchWire={onPatchWire}
      />
    )
  }
  if (doc.kind === 'data_request') {
    return (
      <DataRequestEditor
        rawSnapshot={doc.rawSnapshot}
        studioClient={studioClient}
        environment={environment}
        readOnly={readOnly}
        onPatchWire={onPatchWire}
      />
    )
  }
  return (
    <FormRequestEditor
      rawSnapshot={doc.rawSnapshot}
      studioClient={studioClient}
      environment={environment}
      readOnly={readOnly}
      onPatchWire={onPatchWire}
      recorderDoc={doc}
      onApplyRecorded={onChange}
    />
  )
}

/** Visual codec editor & live read-only Studio schema assistant for non-orchestration UDOs. */
export function ComponentEditorPanel(handle: Handle<ComponentEditorPanelProps>) {
  return () => {
    const {
      doc,
      studioClient,
      onChange,
      captureEditTicket,
      isEditTicketCurrent,
      commitComponentEditWithTicket,
    } = handle.props
    if (doc.kind === 'data_request' || doc.kind === 'form_request' || doc.kind === 'rule') {
      return renderDirectComponentEditor(doc, handle.props)
    }
    let body: RemixNode
    switch (doc.kind) {
      case 'custom_request':
        body = renderCustomEditor(doc, onChange)
        break
      case 'connector':
        body = renderConnectorEditor(doc, onChange)
        break
      case 'notification':
      case 'message':
        body = renderNotificationEditor(doc, onChange)
        break
      case 'logic_extension':
        body = (
          <LogicExtensionEditor
            doc={doc}
            studioClient={studioClient}
            onChange={onChange}
            captureEditTicket={captureEditTicket}
            isEditTicketCurrent={isEditTicketCurrent}
            commitEdit={commitComponentEditWithTicket}
          />
        )
        break
    }

    return P.renderComponentEditorSurface({
      notices: editorNotices(handle.props),
      work: body,
      keptEntries: extractKeptAsSavedEntries(doc.kind, doc.rawSnapshot),
    })
  }
}

const sectionBand = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '12px',
  padding: '12px 0 0',
  borderTop: `1px solid ${color.border}`,
  minWidth: 0,
})
const cardTitle = css({ fontSize: typeScale.sm, fontWeight: 700, color: color.text })
const fieldGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
  alignItems: 'start',
  gap: '8px',
})
