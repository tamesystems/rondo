import type { Handle, RemixNode } from 'remix/component'

import { assertNever } from '@tamesystems/rondo-host'

import { AttachmentEditor } from './attachment-editor.tsx'
import {
  applyWirePatches,
  extractKeptAsSavedEntries,
  parseComponentDocument,
  type WirePatch,
} from './component-codecs.ts'
import * as P from './component-editor-primitives.tsx'
import { ConnectionEditor } from './connection-editor.tsx'
import type { ConnectionSecretReplacement } from './connection-editor-model.ts'
import { ConnectorEditor } from './connector-editor.tsx'
import { CustomRequestEditor } from './custom-request-editor.tsx'
import { DataRequestEditor } from './data-request-editor.tsx'
import { FormRequestEditor } from './form-request-editor.tsx'
import { resolveStudioWriteAuthority } from './lifecycle-permissions.ts'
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

function resolvePatchWire(
  doc: EditableComponentCodecDocument,
  p: ComponentEditorPanelProps,
): (patches: readonly WirePatch[]) => void {
  return (
    p.onPatchWire ??
    ((patches: readonly WirePatch[]) => {
      const next = parseComponentDocument(
        doc.kind,
        applyWirePatches(doc.rawSnapshot, patches),
        doc.fallbackName ?? doc.name,
      )
      if (isEditableComponentCodecDocument(next)) {
        p.onChange(next)
      }
    })
  )
}

async function searchReportVersions(
  studioClient: StudioReadClient,
  reportName: string,
  query: string,
): Promise<readonly { readonly value: string; readonly label: string }[]> {
  const target = reportName.trim()
  if (!target) {
    return []
  }
  const versions = await studioClient.getApplicationVersions(target)
  const q = query.trim().toLowerCase()
  return versions
    .map((item) => ({ value: item.version, label: item.title || item.version }))
    .filter(
      (opt) => !q || opt.value.toLowerCase().includes(q) || opt.label.toLowerCase().includes(q),
    )
}

function connectorSearchHandlers(
  searchComponents: ComponentEditorPanelProps['onSearchComponents'],
) {
  if (!searchComponents) {
    return { onSearchConnections: undefined, onSearchTargets: undefined }
  }
  return {
    onSearchConnections: (query: string) =>
      searchComponents('connection', query).then((items) =>
        items.map((item) => ({
          value: item.name || item.omwObjectName,
          label: item.name || item.omwObjectName,
        })),
      ),
    onSearchTargets: (kind: StudioComponentId, query: string) =>
      searchComponents(kind, query).then((items) =>
        items.map((item) => ({ value: item.omwObjectName, label: item.name })),
      ),
  }
}

function workflowOpenHandler(
  onOpenComponent: ComponentEditorPanelProps['onOpenComponent'],
): ((item: WorkflowCatalogEntry) => void) | undefined {
  if (!onOpenComponent) {
    return undefined
  }
  return (item) =>
    onOpenComponent({
      componentId: 'workflow',
      udoType: 'WORKFLOW',
      udoSubtype: 'WORKFLOW',
      omwObjectName: item.omwObjectName,
      name: item.name,
      description: item.description ?? '',
      productCode: item.productCode ?? '55',
      group: item.group ?? '',
      lifecycle: item.lifecycle ?? 'unknown',
    })
}

type DirectComponentDoc = Exclude<
  EditableComponentCodecDocument,
  { readonly kind: 'logic_extension' }
>

type Op1cDirectDoc = Extract<
  DirectComponentDoc,
  {
    readonly kind:
      | 'report'
      | 'attachment_request'
      | 'watchlist_request'
      | 'schedule'
      | 'cross_reference'
      | 'whitelist'
  }
>

function isOp1cDirectDoc(doc: DirectComponentDoc): doc is Op1cDirectDoc {
  return (
    doc.kind === 'report' ||
    doc.kind === 'attachment_request' ||
    doc.kind === 'watchlist_request' ||
    doc.kind === 'schedule' ||
    doc.kind === 'cross_reference' ||
    doc.kind === 'whitelist'
  )
}

function renderOp1cComponentEditor(
  doc: Op1cDirectDoc,
  p: ComponentEditorPanelProps,
  onPatchWire: (patches: readonly WirePatch[]) => void,
): RemixNode {
  const { studioClient, environment, readOnly = false } = p
  const offline = studioClient.mode === 'offline'
  switch (doc.kind) {
    case 'report':
      return (
        <ReportEditor
          rawSnapshot={doc.rawSnapshot}
          readOnly={readOnly}
          environment={environment}
          offline={offline}
          onSearchVersions={(reportName, query) =>
            searchReportVersions(studioClient, reportName, query)
          }
          onPatchWire={onPatchWire}
        />
      )
    case 'attachment_request':
      return (
        <AttachmentEditor
          rawSnapshot={doc.rawSnapshot}
          studioClient={studioClient}
          readOnly={readOnly}
          environment={environment}
          offline={offline}
          onPatchWire={onPatchWire}
        />
      )
    case 'watchlist_request':
      return (
        <WatchlistEditor
          rawSnapshot={doc.rawSnapshot}
          readOnly={readOnly}
          environment={environment}
          onSearchComponents={p.onSearchComponents}
          onPatchWire={onPatchWire}
        />
      )
    case 'schedule':
      return (
        <ScheduleEditor
          rawSnapshot={doc.rawSnapshot}
          readOnly={readOnly}
          onPatchWire={onPatchWire}
        />
      )
    case 'cross_reference':
      return (
        <CrossReferenceEditor
          rawSnapshot={doc.rawSnapshot}
          readOnly={readOnly}
          onPatchWire={onPatchWire}
        />
      )
    case 'whitelist':
      return (
        <WhiteListEditor
          rawSnapshot={doc.rawSnapshot}
          readOnly={readOnly}
          onPatchWire={onPatchWire}
        />
      )
    default:
      return assertNever(doc)
  }
}

type Op2DirectDoc = Extract<
  DirectComponentDoc,
  { readonly kind: 'workflow' | 'widget' | 'connection' }
>

function isOp2DirectDoc(doc: DirectComponentDoc): doc is Op2DirectDoc {
  return doc.kind === 'workflow' || doc.kind === 'widget' || doc.kind === 'connection'
}

function canWriteConnectionInEnvironment(
  writeClient: StudioWriteClient | undefined,
  env: string,
): boolean {
  return (
    writeClient !== undefined &&
    resolveStudioWriteAuthority({ environment: env, writeClient }).allowed
  )
}

function renderOp2ComponentEditor(
  doc: Op2DirectDoc,
  p: ComponentEditorPanelProps,
  onPatchWire: (patches: readonly WirePatch[]) => void,
): RemixNode {
  const { studioClient, environment, readOnly = false } = p
  const offline = studioClient.mode === 'offline'
  switch (doc.kind) {
    case 'workflow':
      return (
        <WorkflowEditor
          rawSnapshot={doc.rawSnapshot}
          serverSnapshot={p.serverSnapshot}
          sourceFingerprint={p.sourceFingerprint}
          hasUnsavedChanges={p.hasUnsavedChanges}
          readOnly={readOnly}
          environment={environment}
          endpoint={studioClient.endpoint}
          username={studioClient.username}
          omwObjectName={p.omwObjectName}
          lifecycle={p.lifecycle}
          writeClient={p.studioWriteClient}
          workflowItems={p.workflowItems}
          onOpenWorkflow={workflowOpenHandler(p.onOpenComponent)}
          onPatchWire={onPatchWire}
        />
      )
    case 'widget':
      return (
        <WidgetEditor
          rawSnapshot={doc.rawSnapshot}
          readOnly={readOnly}
          environment={environment}
          jetCapability={p.jetCapability}
          offline={offline}
          onSearchComponents={p.onSearchComponents}
          onPatchWire={onPatchWire}
        />
      )
    case 'connection': {
      const connEnv = environment ?? p.studioWriteClient?.environment ?? ''
      return (
        <ConnectionEditor
          rawSnapshot={doc.rawSnapshot}
          environment={connEnv}
          canWriteInEnvironment={canWriteConnectionInEnvironment(p.studioWriteClient, connEnv)}
          readOnly={readOnly}
          pendingSecrets={p.pendingConnectionSecrets}
          onStageSecretReplacement={p.onStageConnectionSecret}
          onPatchWire={onPatchWire}
        />
      )
    }
    default:
      return assertNever(doc)
  }
}

function renderDirectComponentEditor(
  doc: DirectComponentDoc,
  p: ComponentEditorPanelProps,
): RemixNode {
  const { studioClient, onChange, environment, readOnly = false } = p
  const offline = studioClient.mode === 'offline'
  const onPatchWire = resolvePatchWire(doc, p)
  if (isOp1cDirectDoc(doc)) {
    return renderOp1cComponentEditor(doc, p, onPatchWire)
  }
  if (isOp2DirectDoc(doc)) {
    return renderOp2ComponentEditor(doc, p, onPatchWire)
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
