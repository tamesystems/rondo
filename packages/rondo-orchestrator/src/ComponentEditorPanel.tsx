import type { Handle, RemixNode } from 'remix/component'

import { assertNever } from '@tamesystems/rondo-host'

import { AttachmentEditor } from './attachment-editor.tsx'
import { extractKeptAsSavedEntries, type WirePatch } from './component-codecs.ts'
import * as P from './component-editor-primitives.tsx'
import { ConnectionEditor } from './connection-editor.tsx'
import type { ConnectionSecretReplacement } from './connection-editor-model.ts'
import { ConnectorEditor } from './connector-editor.tsx'
import { CustomRequestEditor } from './custom-request-editor.tsx'
import { DataRequestEditor } from './data-request-editor.tsx'
import {
  canWriteConnectionInEnvironment,
  connectorSearchHandlers,
  resolvePatchWire,
  searchReportVersions,
  workflowOpenHandler,
} from './editor-wire-kit.ts'
import { FormRequestEditor } from './form-request-editor.tsx'
import { LogicExtensionEditor, type LogicExtensionCommitOutcome } from './LogicExtensionEditor.tsx'
import { MessageEditor } from './message-editor.tsx'
import { NotificationEditor } from './notification-editor.tsx'
import { ReportEditor } from './report-editor.tsx'
import { RuleEditor } from './rule-editor.tsx'
import type { StudioReadClient } from './studio-client.ts'
import type { StudioWriteClient } from './studio-write-client.ts'
import type { StudioComponentId, UdoCatalogItem, UdoLifecycleState } from './udo-catalog.ts'
import { ScheduleEditor, WatchlistEditor } from './watchlist-schedule-editors.tsx'
import type { JetCapabilityCheck, JetCapabilityInput } from './widget-editor-model.ts'
import { WidgetEditor } from './widget-editor.tsx'
import {
  isEditableComponentCodecDocument,
  type EditableComponentCodecDocument,
  type WorkbenchAsyncTicket,
} from './workbench-doc.ts'
import type { WorkflowCatalogEntry } from './workflow-editor-model.ts'
import { WorkflowEditor } from './workflow-editor.tsx'
import { CrossReferenceEditor, WhiteListEditor } from './xref-whitelist-editors.tsx'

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
  readonly studioWriteClient?: StudioWriteClient | undefined
  readonly omwObjectName?: string | undefined
  readonly serverSnapshot?: Readonly<Record<string, unknown>> | undefined
  readonly sourceFingerprint?: string | undefined
  readonly hasUnsavedChanges?: boolean | undefined
  readonly lifecycle?: UdoLifecycleState | undefined
  readonly jetCapability?: JetCapabilityInput | JetCapabilityCheck | undefined
  readonly workflowItems?: readonly WorkflowCatalogEntry[] | undefined
  readonly pendingConnectionSecrets?: readonly ConnectionSecretReplacement[] | undefined
  readonly onStageConnectionSecret?:
    | ((replacement: ConnectionSecretReplacement) => void)
    | undefined
}

type DirectComponentDoc = Exclude<
  EditableComponentCodecDocument,
  { readonly kind: 'logic_extension' }
>

type EditorDocs = {
  [
    K in
      | 'report'
      | 'attachment_request'
      | 'watchlist_request'
      | 'schedule'
      | 'cross_reference'
      | 'whitelist'
      | 'workflow'
      | 'widget'
      | 'connection'
  ]: Extract<DirectComponentDoc, { readonly kind: K }>
}

type PatchWire = (patches: readonly WirePatch[]) => void

type EditorRegistry = {
  readonly [K in keyof EditorDocs]: (
    doc: EditorDocs[K],
    p: ComponentEditorPanelProps,
    onPatchWire: PatchWire,
  ) => RemixNode
}

function wire(doc: EditorDocs[keyof EditorDocs], p: ComponentEditorPanelProps, patch: PatchWire) {
  return { rawSnapshot: doc.rawSnapshot, readOnly: p.readOnly ?? false, onPatchWire: patch }
}

function isOffline(p: ComponentEditorPanelProps): boolean {
  return p.studioClient.mode === 'offline'
}

export const EDITOR_REGISTRY: EditorRegistry = {
  report: (doc, p, patch) => (
    <ReportEditor
      {...wire(doc, p, patch)}
      environment={p.environment}
      offline={isOffline(p)}
      onSearchVersions={(name, query) => searchReportVersions(p.studioClient, name, query)}
    />
  ),
  attachment_request: (doc, p, patch) => (
    <AttachmentEditor
      {...wire(doc, p, patch)}
      studioClient={p.studioClient}
      environment={p.environment}
      offline={isOffline(p)}
    />
  ),
  watchlist_request: (doc, p, patch) => (
    <WatchlistEditor
      {...wire(doc, p, patch)}
      environment={p.environment}
      onSearchComponents={p.onSearchComponents}
    />
  ),
  schedule: (doc, p, patch) => <ScheduleEditor {...wire(doc, p, patch)} />,
  cross_reference: (doc, p, patch) => <CrossReferenceEditor {...wire(doc, p, patch)} />,
  whitelist: (doc, p, patch) => <WhiteListEditor {...wire(doc, p, patch)} />,
  workflow: (doc, p, patch) => (
    <WorkflowEditor
      {...wire(doc, p, patch)}
      serverSnapshot={p.serverSnapshot}
      sourceFingerprint={p.sourceFingerprint}
      hasUnsavedChanges={p.hasUnsavedChanges}
      environment={p.environment}
      endpoint={p.studioClient.endpoint}
      username={p.studioClient.username}
      omwObjectName={p.omwObjectName}
      lifecycle={p.lifecycle}
      writeClient={p.studioWriteClient}
      workflowItems={p.workflowItems}
      onOpenWorkflow={workflowOpenHandler(p.onOpenComponent)}
    />
  ),
  widget: (doc, p, patch) => (
    <WidgetEditor
      {...wire(doc, p, patch)}
      environment={p.environment}
      jetCapability={p.jetCapability}
      offline={isOffline(p)}
      onSearchComponents={p.onSearchComponents}
    />
  ),
  connection: (doc, p, patch) => {
    const env = p.environment ?? p.studioWriteClient?.environment ?? ''
    return (
      <ConnectionEditor
        {...wire(doc, p, patch)}
        environment={env}
        canWriteInEnvironment={canWriteConnectionInEnvironment(p.studioWriteClient, env)}
        pendingSecrets={p.pendingConnectionSecrets}
        onStageSecretReplacement={p.onStageConnectionSecret}
      />
    )
  },
}

function isRegisteredDoc(doc: DirectComponentDoc): doc is EditorDocs[keyof EditorDocs] {
  return Object.hasOwn(EDITOR_REGISTRY, doc.kind)
}

function renderRegisteredEditor<K extends keyof EditorDocs>(
  kind: K,
  doc: EditorDocs[K],
  p: ComponentEditorPanelProps,
  onPatchWire: PatchWire,
): RemixNode {
  return EDITOR_REGISTRY[kind](doc, p, onPatchWire)
}

function renderDirectComponentEditor(
  doc: DirectComponentDoc,
  p: ComponentEditorPanelProps,
): RemixNode {
  const { studioClient, onChange, environment, readOnly = false } = p
  const offline = studioClient.mode === 'offline'
  const onPatchWire = resolvePatchWire(doc, p)
  if (isRegisteredDoc(doc)) {
    return renderRegisteredEditor(doc.kind, doc, p, onPatchWire)
  }
  switch (doc.kind) {
    case 'rule':
      return (
        <RuleEditor
          rawSnapshot={doc.rawSnapshot}
          readOnly={readOnly}
          scriptRuntimeAvailability={p.scriptRuntimeAvailability}
          onPatchWire={onPatchWire}
        />
      )
    case 'data_request':
      return (
        <DataRequestEditor
          rawSnapshot={doc.rawSnapshot}
          studioClient={studioClient}
          environment={environment}
          readOnly={readOnly}
          onPatchWire={onPatchWire}
        />
      )
    case 'form_request':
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
    case 'connector':
      return (
        <ConnectorEditor
          rawSnapshot={doc.rawSnapshot}
          readOnly={readOnly}
          offline={offline}
          scriptRuntimeAvailability={p.scriptRuntimeAvailability}
          {...connectorSearchHandlers(p.onSearchComponents)}
          onPatchWire={onPatchWire}
        />
      )
    case 'custom_request':
      return (
        <CustomRequestEditor
          rawSnapshot={doc.rawSnapshot}
          readOnly={readOnly}
          environment={environment}
          offline={offline}
          scriptRuntimeAvailability={p.scriptRuntimeAvailability}
          onPatchWire={onPatchWire}
        />
      )
    case 'message':
      return (
        <MessageEditor
          rawSnapshot={doc.rawSnapshot}
          readOnly={readOnly}
          onPatchWire={onPatchWire}
        />
      )
    case 'notification':
      return (
        <NotificationEditor
          rawSnapshot={doc.rawSnapshot}
          readOnly={readOnly}
          environment={environment}
          onSearchComponents={p.onSearchComponents}
          onOpenComponent={p.onOpenComponent}
          onPatchWire={onPatchWire}
        />
      )
    default:
      return assertNever(doc)
  }
}

/** Visual codec editor & live read-only Studio schema assistant for non-orchestration UDOs. */
export function ComponentEditorPanel(handle: Handle<ComponentEditorPanelProps>) {
  return () => {
    const p = handle.props
    const {
      doc,
      studioClient,
      onChange,
      captureEditTicket,
      isEditTicketCurrent,
      commitComponentEditWithTicket,
    } = p
    if (doc.kind !== 'logic_extension') {
      return renderDirectComponentEditor(doc, p)
    }
    return P.renderComponentEditorSurface({
      notices: [
        p.readOnly ? P.renderEditorReadOnlyBanner({ editable: false, canReserve: false }) : null,
      ],
      work: (
        <LogicExtensionEditor
          doc={doc}
          studioClient={studioClient}
          onChange={onChange}
          onPatchWire={resolvePatchWire(doc, p)}
          readOnly={p.readOnly}
          captureEditTicket={captureEditTicket}
          isEditTicketCurrent={isEditTicketCurrent}
          commitEdit={commitComponentEditWithTicket}
        />
      ),
      keptEntries: extractKeptAsSavedEntries(doc.kind, doc.rawSnapshot),
    })
  }
}
