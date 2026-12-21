import type { Handle, RemixNode } from 'remix/component'

import { assertNever } from '@tamesystems/rondo-host'

import {
  applyWirePatches,
  extractKeptAsSavedEntries,
  parseComponentDocument,
  type WirePatch,
} from './component-codecs.ts'
import * as P from './component-editor-primitives.tsx'
import { ConnectorEditor } from './connector-editor.tsx'
import { CustomRequestEditor } from './custom-request-editor.tsx'
import { DataRequestEditor } from './data-request-editor.tsx'
import { FormRequestEditor } from './form-request-editor.tsx'
import { LogicExtensionEditor, type LogicExtensionCommitOutcome } from './LogicExtensionEditor.tsx'
import { MessageEditor } from './message-editor.tsx'
import { NotificationEditor } from './notification-editor.tsx'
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

function renderDirectComponentEditor(
  doc: Exclude<EditableComponentCodecDocument, { readonly kind: 'logic_extension' }>,
  p: ComponentEditorPanelProps,
): RemixNode {
  const { studioClient, onChange, environment, readOnly = false } = p
  const searchComponents = p.onSearchComponents
  const offline = studioClient.mode === 'offline'
  const onPatchWire = resolvePatchWire(doc, p)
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
          onSearchConnections={
            searchComponents
              ? (query) =>
                  searchComponents('connection', query).then((items) =>
                    items.map((item) => ({
                      value: item.name || item.omwObjectName,
                      label: item.name || item.omwObjectName,
                    })),
                  )
              : undefined
          }
          onSearchTargets={
            searchComponents
              ? (kind, query) =>
                  searchComponents(kind, query).then((items) =>
                    items.map((item) => ({
                      value: item.omwObjectName,
                      label: item.name,
                    })),
                  )
              : undefined
          }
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
          onSearchComponents={searchComponents}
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
