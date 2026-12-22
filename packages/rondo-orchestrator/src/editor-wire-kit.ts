/** Wire, search and write-authority helpers shared by the component editors. */
import { applyWirePatches, parseComponentDocument, type WirePatch } from './component-codecs.ts'
import { resolveStudioWriteAuthority } from './lifecycle-permissions.ts'
import type { StudioReadClient } from './studio-client.ts'
import type { StudioWriteClient } from './studio-write-client.ts'
import type { StudioComponentId, UdoCatalogItem } from './udo-catalog.ts'
import {
  isEditableComponentCodecDocument,
  type EditableComponentCodecDocument,
} from './workbench-doc.ts'
import type { WorkflowCatalogEntry } from './workflow-editor-model.ts'

type SearchComponents = (
  family: StudioComponentId,
  query: string,
) => Promise<readonly UdoCatalogItem[]>

export function resolvePatchWire(
  doc: EditableComponentCodecDocument,
  p: {
    readonly onPatchWire?: ((patches: readonly WirePatch[]) => void) | undefined
    readonly onChange: (next: EditableComponentCodecDocument) => void
  },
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

export async function searchReportVersions(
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

export function connectorSearchHandlers(searchComponents: SearchComponents | undefined) {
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

export function workflowOpenHandler(
  onOpenComponent: ((item: UdoCatalogItem) => void) | undefined,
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
      productCode: item.productCode ?? '',
      group: item.group ?? '',
      lifecycle: item.lifecycle ?? 'unknown',
    })
}

export function canWriteConnectionInEnvironment(
  writeClient: StudioWriteClient | undefined,
  env: string,
): boolean {
  return (
    writeClient !== undefined &&
    resolveStudioWriteAuthority({ environment: env, writeClient }).allowed
  )
}
