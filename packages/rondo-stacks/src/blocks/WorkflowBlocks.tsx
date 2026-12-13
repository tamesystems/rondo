import { css, on, type RemixNode } from 'remix/component'

import {
  Banner,
  Button,
  card,
  color,
  Icon,
  ModalDialog,
  muted,
  SelectField,
  StatusBadge,
  TextAreaField,
  typeScale,
} from '@tamesystems/rondo-ui'

import { evaluateApprovalDecision, type ApprovalSlaStatus } from '../approvals.ts'
import { formatCellValue } from '../table-utils.ts'
import { selectAttachmentsViewModel, uiStateKey } from '../block-viewmodels.ts'
import {
  evaluatePredicate,
  evaluateText,
  formatDisplayValue,
  readPath,
  type EvalContext,
} from '../eval.ts'
import {
  applyColumnMapping,
  parseSpreadsheetFile,
  suggestColumnMapping,
  type ParsedSpreadsheet,
} from '../file-import.ts'
import type { ActionButtonSpec, StackAction, StackBlock } from '../spec.ts'
import { downloadTemplateCsv } from '../table-utils.ts'
import {
  actionRow,
  attachCard,
  attachComposer,
  attachHeader,
  attachItem,
  attachLink,
  attachList,
  attachNotePre,
  attachUploadBtn,
  attachUploadDisabled,
  attachUploadHint,
  attachUploadRow,
  emptyState,
  factsTitle,
  hiddenFileInput,
  mapperActions,
  mapperBox,
  mapperGrid,
  mapperPreviewGrid,
  mapperPreviewRow,
  mapperPreviewTitle,
  mapperPreviewWrap,
  springboardAddTile,
  springboardDesc,
  springboardGrid,
  springboardTile,
  springboardTitle,
  springboardTop,
  uploadActions,
  uploadBtnDisabled,
  uploadBtnLabel,
  uploadCard,
  uploadDesc,
  uploadErrorText,
  uploadHeader,
  uploadMetaLine,
  uploadTitleWrap,
} from './block-styles.ts'
import type { BlockCallbacks } from './block-types.ts'
import { renderActionButton } from './canvas-decorator.tsx'

interface UploadMeta {
  readonly filename?: string | undefined
  readonly rowCount?: number | undefined
  readonly error?: string | undefined
}

function readUploadMeta(state: Readonly<Record<string, unknown>>, key: string): UploadMeta {
  const raw = readPath(state, key)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {}
  }
  const candidate = raw as Partial<UploadMeta>
  return {
    filename: typeof candidate.filename === 'string' ? candidate.filename : undefined,
    rowCount: typeof candidate.rowCount === 'number' ? candidate.rowCount : undefined,
    error: typeof candidate.error === 'string' ? candidate.error : undefined,
  }
}

function renderFileUploadStatus(meta: UploadMeta): RemixNode {
  return (
    <>
      {meta.rowCount !== undefined && meta.filename ? (
        <div>
          <StatusBadge
            tone="success"
            icon="check"
            label={`Loaded ${meta.rowCount.toLocaleString()} ${meta.rowCount === 1 ? 'row' : 'rows'} from ${meta.filename}`}
          />
        </div>
      ) : null}
      {meta.error ? (
        <p role="alert" mix={uploadErrorText}>
          {meta.error}
        </p>
      ) : null}
    </>
  )
}

interface PendingUploadMapping {
  readonly data: ParsedSpreadsheet
  readonly mapping: Readonly<Record<string, string>>
}

function readPendingUploadMapping(
  state: Readonly<Record<string, unknown>>,
  key: string,
): PendingUploadMapping | undefined {
  const raw = readPath(state, key)
  if (typeof raw !== 'object' || raw === null || !('data' in raw) || !('mapping' in raw)) {
    return undefined
  }
  return raw as PendingUploadMapping
}

function renderUploadColumnMapper(options: {
  readonly block: Extract<StackBlock, { kind: 'fileUpload' }>
  readonly requiredCols: readonly string[]
  readonly pending: PendingUploadMapping
  readonly pendingKey: string
  readonly metaKey: string
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, requiredCols, pending, pendingKey, metaKey, callbacks } = options
  const allMapped = requiredCols.every((col) => (pending.mapping[col] ?? '').trim() !== '')
  const previewRows = pending.data.rows.slice(0, 3)
  return (
    <div mix={mapperBox} aria-label="Map spreadsheet columns">
      <Banner
        tone="info"
        headline={`Map columns from ${pending.data.filename}`}
        guidance="Match your spreadsheet columns to the required fields below, then load all rows."
      />
      <div mix={mapperGrid}>
        {requiredCols.map((reqCol) => (
          <SelectField
            key={reqCol}
            id={`map-${block.id}-${reqCol}`}
            label={`Required: ${reqCol}`}
            value={pending.mapping[reqCol] ?? ''}
            options={[
              { value: '', label: 'Choose spreadsheet column…' },
              ...pending.data.headers.map((hdr) => ({ value: hdr, label: hdr })),
            ]}
            onChange={(sourceHeader) =>
              callbacks.onSetState(pendingKey, {
                ...pending,
                mapping: { ...pending.mapping, [reqCol]: sourceHeader },
              })
            }
          />
        ))}
      </div>
      {previewRows.length > 0 ? (
        <div mix={mapperPreviewWrap}>
          <span mix={mapperPreviewTitle}>{`Preview (first ${previewRows.length} rows)`}</span>
          <div mix={mapperPreviewGrid}>
            {previewRows.map((row, idx) => (
              <div key={idx} mix={mapperPreviewRow}>
                {requiredCols
                  .map((reqCol) => {
                    const src = pending.mapping[reqCol]
                    const val = src ? (row[src] ?? '') : '—'
                    return `${reqCol}: ${val || '—'}`
                  })
                  .join(' · ')}
              </div>
            ))}
          </div>
        </div>
      ) : null}
      <div mix={mapperActions}>
        <Button
          size="sm"
          variant="primary"
          disabled={!allMapped}
          onPress={() => {
            const mappedRows = applyColumnMapping(pending.data.rows, pending.mapping)
            callbacks.onSetState(block.targetStateKey, mappedRows)
            callbacks.onSetState(pendingKey, undefined)
            callbacks.onSetState(metaKey, {
              filename: pending.data.filename,
              rowCount: mappedRows.length,
            })
          }}
        >
          {`Apply mapping & load ${pending.data.rows.length.toLocaleString()} rows`}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onPress={() => callbacks.onSetState(pendingKey, undefined)}
        >
          Cancel
        </Button>
      </div>
    </div>
  )
}

function processUploadedSpreadsheet(options: {
  readonly file: File
  readonly block: Extract<StackBlock, { kind: 'fileUpload' }>
  readonly requiredCols: readonly string[]
  readonly metaKey: string
  readonly pendingKey: string
  readonly callbacks: BlockCallbacks
}): void {
  const { file, block, requiredCols, metaKey, pendingKey, callbacks } = options
  void parseSpreadsheetFile(file, { maxRows: block.maxRows }).then((result) => {
    if (!result.ok) {
      callbacks.onSetState(pendingKey, undefined)
      callbacks.onSetState(metaKey, { filename: file.name, error: result.error })
      return
    }
    const headerSet = new Set(result.data.headers)
    const missing = requiredCols.filter((col) => !headerSet.has(col))
    if (missing.length > 0) {
      callbacks.onSetState(metaKey, {})
      callbacks.onSetState(pendingKey, {
        data: result.data,
        mapping: suggestColumnMapping(result.data.headers, requiredCols),
      })
      return
    }
    callbacks.onSetState(pendingKey, undefined)
    callbacks.onSetState(block.targetStateKey, result.data.rows)
    callbacks.onSetState(metaKey, {
      filename: result.data.filename,
      rowCount: result.data.rows.length,
    })
  })
}

function renderUploadClearButton(options: {
  readonly show: boolean
  readonly busy: boolean
  readonly onClear: () => void
}): RemixNode {
  if (!options.show) {
    return null
  }
  return (
    <Button size="sm" variant="ghost" disabled={options.busy} onPress={options.onClear}>
      Clear
    </Button>
  )
}

export function renderFileUploadBlock(
  block: Extract<StackBlock, { kind: 'fileUpload' }>,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const metaKey = uiStateKey.uploadMeta(block.id)
  const pendingKey = `__upload_pending_${block.id}`
  const meta = readUploadMeta(ctx.state, metaKey)
  const pending = readPendingUploadMapping(ctx.state, pendingKey)
  const isEditor = callbacks.editor !== undefined
  const disabled = isEditor || callbacks.busy
  const requiredCols = (block.requiredColumns ?? []).filter((col) => col.trim() !== '')

  const handleFile = (file: File) =>
    processUploadedSpreadsheet({ file, block, requiredCols, metaKey, pendingKey, callbacks })

  return (
    <section key={block.id} mix={[card, uploadCard]}>
      <div mix={uploadHeader}>
        <div mix={uploadTitleWrap}>
          <h3 mix={factsTitle}>{block.title}</h3>
          {block.description ? <p mix={[muted, uploadDesc]}>{block.description}</p> : null}
        </div>
        <div mix={uploadActions}>
          {requiredCols.length > 0 && !isEditor ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={callbacks.busy}
              onPress={() => downloadTemplateCsv(block.title, requiredCols)}
            >
              <Icon name="download" size={14} />
              Download template (.csv)
            </Button>
          ) : null}
          <label
            mix={[
              uploadBtnLabel,
              disabled ? uploadBtnDisabled : undefined,
              on('click', (event) => {
                if (disabled) {
                  event.preventDefault()
                }
              }),
            ]}
          >
            <Icon name="upload" size={14} />
            Choose CSV or Excel file
            <input
              type="file"
              accept=".csv,.xlsx,.xls,text/csv"
              disabled={disabled}
              mix={[
                hiddenFileInput,
                on('change', (event) => {
                  const file = event.currentTarget.files?.[0]
                  event.currentTarget.value = ''
                  if (file && !isEditor) {
                    handleFile(file)
                  }
                }),
              ]}
            />
          </label>
          {renderUploadClearButton({
            show: meta.rowCount !== undefined && !isEditor,
            busy: callbacks.busy,
            onClear: () => {
              callbacks.onSetState(block.targetStateKey, [])
              callbacks.onSetState(metaKey, {})
            },
          })}
        </div>
      </div>
      {requiredCols.length > 0 ? (
        <p mix={[muted, uploadMetaLine]}>
          {`Required columns: ${requiredCols.join(', ')}`}
          {block.maxRows ? ` · Up to ${block.maxRows.toLocaleString()} rows` : ''}
        </p>
      ) : null}
      {renderFileUploadStatus(meta)}
      {pending !== undefined && !isEditor
        ? renderUploadColumnMapper({
            block,
            requiredCols,
            pending,
            pendingKey,
            metaKey,
            callbacks,
          })
        : null}
    </section>
  )
}

function renderAttachmentNoteComposer(options: {
  readonly block: Extract<StackBlock, { kind: 'attachments' }>
  readonly ctx: EvalContext
  readonly stateKey: string
  readonly draftKey: string
  readonly draftText: string
  readonly disabled: boolean
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, ctx, stateKey, draftKey, draftText, disabled, callbacks } = options
  const nativeMo = block.mediaObject
  const hasOrchAdd = Boolean(block.addBinding && block.addBinding.trim() !== '')
  if (!nativeMo && !hasOrchAdd) {
    return null
  }
  const noteInput = block.addNoteInput?.trim() || 'Text'
  const handleSave = () => {
    if (nativeMo && callbacks.onAddNativeAttachmentNote) {
      const keys = nativeMo.keyInputs.map((expr) => evaluateText(expr, ctx))
      callbacks.onAddNativeAttachmentNote(stateKey, nativeMo.structure, keys, draftText, draftKey)
      return
    }
    callbacks.onRunActions([
      {
        type: 'callOrchestration',
        binding: block.addBinding ?? '',
        inputs: { ...block.inputs, [noteInput]: { $state: draftKey } },
        confirm: true,
        onSuccess: [
          { type: 'setState', key: draftKey, value: '' },
          {
            type: 'callOrchestration',
            binding: block.binding,
            inputs: block.inputs,
            targetStateKey: stateKey,
          },
        ],
      },
    ])
  }
  return (
    <div mix={attachComposer}>
      <TextAreaField
        id={`attach-note-${block.id}`}
        label="Add note"
        value={draftText}
        rows={3}
        placeholder="Enter a note to save to JD Edwards…"
        disabled={disabled}
        onChange={(value) => callbacks.onSetState(draftKey, value)}
      />
      <div>
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled || draftText.trim() === ''}
          onPress={handleSave}
        >
          Save note to EnterpriseOne
        </Button>
      </div>
    </div>
  )
}

function renderAttachmentBinaryUploader(options: {
  readonly block: Extract<StackBlock, { kind: 'attachments' }>
  readonly stateKey: string
  readonly disabled: boolean
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, stateKey, disabled, callbacks } = options
  if (!block.uploadBinding || block.uploadBinding.trim() === '') {
    return null
  }
  const accept = (
    block.acceptedFileTypes ?? ['.pdf', '.png', '.jpg', '.jpeg', '.xlsx', '.csv']
  ).join(',')
  const maxMb = block.maxFileSizeMb ?? 5
  return (
    <div mix={attachUploadRow}>
      <label mix={[attachUploadBtn, disabled ? attachUploadDisabled : undefined]}>
        <Icon name="upload" size={13} />
        <span>Attach file</span>
        <input
          type="file"
          accept={accept}
          disabled={disabled}
          aria-label={`Upload attachment for ${block.title}`}
          mix={[
            hiddenFileInput,
            on('change', (event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (file && block.uploadBinding) {
                callbacks.onUploadAttachment?.({
                  uploadBinding: block.uploadBinding,
                  refreshBinding: block.binding,
                  inputs: block.inputs,
                  targetStateKey: stateKey,
                  file,
                  acceptedFileTypes: block.acceptedFileTypes,
                  maxFileSizeMb: block.maxFileSizeMb,
                })
              }
            }),
          ]}
        />
      </label>
      <span mix={[muted, attachUploadHint]}>{`Up to ${maxMb} MB (${accept})`}</span>
    </div>
  )
}

interface InlinePreviewState {
  readonly fileName: string
  readonly mimeType: string
  readonly dataUri: string
  readonly sequence?: number | undefined
}

function isSafePreviewUri(uri: string): boolean {
  return (
    uri.startsWith('data:application/pdf;') ||
    uri.startsWith('data:image/') ||
    uri.startsWith('blob:')
  )
}

function readInlinePreview(
  state: Readonly<Record<string, unknown>>,
  stateKey: string,
): InlinePreviewState | undefined {
  const raw = readPath(state, `__mo_preview_${stateKey}`)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined
  }
  const rec = raw as Record<string, unknown>
  const uri = typeof rec['dataUri'] === 'string' ? rec['dataUri'].trim() : ''
  if (uri === '' || !isSafePreviewUri(uri)) {
    return undefined
  }
  const fileName =
    typeof rec['fileName'] === 'string' && rec['fileName'] !== '' ? rec['fileName'] : 'Attachment'
  const mimeType =
    typeof rec['mimeType'] === 'string' ? rec['mimeType'] : 'application/octet-stream'
  const sequence = typeof rec['sequence'] === 'number' ? rec['sequence'] : undefined
  return { fileName, mimeType, dataUri: uri, sequence }
}

function renderDocumentStage(options: {
  readonly preview: InlinePreviewState
  readonly isPdf: boolean
  readonly zoom: number
  readonly rotation: number
  readonly tall?: boolean | undefined
}): RemixNode {
  const { preview, isPdf, zoom, rotation, tall = false } = options
  if (isPdf) {
    return (
      <object
        data={preview.dataUri}
        type="application/pdf"
        aria-label={`Inline PDF preview of ${preview.fileName}`}
        mix={[docViewerPdf, tall ? docViewerPdfTall : undefined]}
        style={{ transform: `scale(${zoom / 100}) rotate(${rotation}deg)` }}
      >
        <p mix={muted}>
          PDF preview unavailable in this browser. Download or open directly from JD Edwards.
        </p>
      </object>
    )
  }
  return (
    <img
      src={preview.dataUri}
      alt={`Inline preview of ${preview.fileName}`}
      mix={docViewerImg}
      style={{ transform: `scale(${zoom / 100}) rotate(${rotation}deg)` }}
    />
  )
}

function renderInlineDocumentViewer(options: {
  readonly preview: InlinePreviewState
  readonly stateKey: string
  readonly ctx: EvalContext
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { preview, stateKey, ctx, callbacks } = options
  const zoomKey = `__mo_zoom_${stateKey}`
  const rotKey = `__mo_rot_${stateKey}`
  const modalKey = `__mo_modal_${stateKey}`
  const rawZoom = readPath(ctx.state, zoomKey)
  const zoom = typeof rawZoom === 'number' && rawZoom >= 50 && rawZoom <= 200 ? rawZoom : 100
  const rawRot = readPath(ctx.state, rotKey)
  const rotation = typeof rawRot === 'number' ? rawRot % 360 : 0
  const expanded = readPath(ctx.state, modalKey) === true
  const isPdf =
    preview.mimeType.toLowerCase().includes('pdf') ||
    preview.dataUri.startsWith('data:application/pdf;') ||
    preview.fileName.toLowerCase().endsWith('.pdf')

  const controls = (
    <div mix={docViewerControls}>
      <Button
        size="sm"
        variant="ghost"
        ariaLabel="Zoom out"
        onPress={() => callbacks.onSetState(zoomKey, Math.max(50, zoom - 25))}
      >
        -
      </Button>
      <span mix={muted}>{`${zoom}%`}</span>
      <Button
        size="sm"
        variant="ghost"
        ariaLabel="Zoom in"
        onPress={() => callbacks.onSetState(zoomKey, Math.min(200, zoom + 25))}
      >
        +
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onPress={() => callbacks.onSetState(rotKey, (rotation + 90) % 360)}
      >
        Rotate
      </Button>
      {!expanded ? (
        <Button size="sm" variant="ghost" onPress={() => callbacks.onSetState(modalKey, true)}>
          Expand
        </Button>
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        onPress={() => {
          callbacks.onSetState(modalKey, false)
          callbacks.onClearAttachmentPreview?.(stateKey)
        }}
      >
        Close
      </Button>
    </div>
  )

  return (
    <>
      <div mix={docViewerBox} data-doc-viewer={stateKey}>
        <div mix={docViewerBar}>
          <strong mix={docViewerName}>{preview.fileName}</strong>
          {controls}
        </div>
        <div mix={docViewerStage}>{renderDocumentStage({ preview, isPdf, zoom, rotation })}</div>
      </div>
      {expanded ? (
        <ModalDialog
          title={preview.fileName}
          onCancel={() => callbacks.onSetState(modalKey, false)}
          footer={
            <Button
              size="sm"
              variant="secondary"
              onPress={() => callbacks.onSetState(modalKey, false)}
            >
              Done
            </Button>
          }
        >
          <div mix={docViewerModalBody}>
            {controls}
            <div mix={docViewerModalStage}>
              {renderDocumentStage({ preview, isPdf, zoom, rotation, tall: true })}
            </div>
          </div>
        </ModalDialog>
      ) : null}
    </>
  )
}

function renderAttachmentItemsList(options: {
  readonly items: ReturnType<typeof selectAttachmentsViewModel>['items']
  readonly nativeMo: Extract<StackBlock, { kind: 'attachments' }>['mediaObject']
  readonly allowInlinePreview: boolean
  readonly stateKey: string
  readonly ctx: EvalContext
  readonly disabled: boolean
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { items, nativeMo, allowInlinePreview, stateKey, ctx, disabled, callbacks } = options
  if (items.length === 0) {
    return null
  }
  const canPreviewBinary =
    allowInlinePreview &&
    nativeMo !== undefined &&
    callbacks.onPreviewNativeAttachment !== undefined
  return (
    <ul mix={attachList}>
      {items.map((item, idx) => {
        const seq = item.sequence
        return (
          <li key={`${item.name}-${idx}`} mix={attachItem}>
            {item.url ? (
              <a href={item.url} target="_blank" rel="noopener noreferrer" mix={attachLink}>
                <span>{item.name}</span>
                <Icon name="external" size={13} />
              </a>
            ) : (
              <span>{item.name}</span>
            )}
            {canPreviewBinary && seq !== undefined ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled}
                onPress={() => {
                  const keys = nativeMo.keyInputs.map((expr) => evaluateText(expr, ctx))
                  callbacks.onPreviewNativeAttachment?.(
                    stateKey,
                    nativeMo.structure,
                    keys,
                    seq,
                    item.name,
                  )
                }}
              >
                Preview
              </Button>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

function triggerAttachmentRefresh(
  block: Extract<StackBlock, { kind: 'attachments' }>,
  stateKey: string,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): void {
  const nativeMo = block.mediaObject
  if (nativeMo && callbacks.onLoadNativeAttachments) {
    const keys = nativeMo.keyInputs.map((expr) => evaluateText(expr, ctx))
    callbacks.onLoadNativeAttachments(stateKey, nativeMo.structure, keys)
    return
  }
  callbacks.onRunActions([
    {
      type: 'callOrchestration',
      binding: block.binding,
      inputs: block.inputs,
      targetStateKey: stateKey,
    },
  ])
}

function attachmentEmptyText(loaded: unknown, customMessage: string | undefined): string {
  if (loaded === undefined) {
    return customMessage ?? 'Click Load attachments to view notes and files from JD Edwards.'
  }
  if (customMessage !== undefined && !/\bselect\b/i.test(customMessage)) {
    return customMessage
  }
  return 'No notes or attachments found for this record.'
}

export function renderAttachmentsBlock(
  block: Extract<StackBlock, { kind: 'attachments' }>,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const stateKey = uiStateKey.attachments(block.id)
  const draftKey = uiStateKey.attachmentsDraft(block.id)
  const loaded = readPath(ctx.state, stateKey)
  const draftText = formatDisplayValue(readPath(ctx.state, draftKey))
  const disabled = callbacks.editor !== undefined || callbacks.busy
  const { noteText, items } = selectAttachmentsViewModel(block, loaded)
  const hasData = noteText !== '' || items.length > 0
  const allowInlinePreview = block.preview === 'inline' || block.preview === 'split'
  const activePreview = allowInlinePreview ? readInlinePreview(ctx.state, stateKey) : undefined
  const bodyLayout =
    block.preview === 'split' && activePreview !== undefined ? docViewerSplit : undefined

  return (
    <section key={block.id} aria-label={block.title} mix={[card, attachCard]}>
      <div mix={attachHeader}>
        <h3 mix={factsTitle}>{block.title}</h3>
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled}
          onPress={() => triggerAttachmentRefresh(block, stateKey, ctx, callbacks)}
        >
          {loaded === undefined ? 'Load attachments' : 'Refresh attachments'}
        </Button>
      </div>
      <div mix={bodyLayout}>
        <div mix={docViewerCol}>
          {noteText !== '' ? <pre mix={attachNotePre}>{noteText}</pre> : null}
          {renderAttachmentItemsList({
            items,
            nativeMo: block.mediaObject,
            allowInlinePreview,
            stateKey,
            ctx,
            disabled,
            callbacks,
          })}
          {!hasData ? (
            <p mix={[muted, emptyState]}>{attachmentEmptyText(loaded, block.emptyMessage)}</p>
          ) : null}
          {renderAttachmentNoteComposer({
            block,
            ctx,
            stateKey,
            draftKey,
            draftText,
            disabled,
            callbacks,
          })}
          {renderAttachmentBinaryUploader({ block, stateKey, disabled, callbacks })}
        </div>
        {activePreview !== undefined
          ? renderInlineDocumentViewer({ preview: activePreview, stateKey, ctx, callbacks })
          : null}
      </div>
    </section>
  )
}

const docViewerSplit = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '12px',
  alignItems: 'start',
  '@container (min-width: 640px)': {
    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.25fr)',
  },
})
const docViewerCol = css({ display: 'grid', gap: '8px', minWidth: 0 })
const docViewerBox = css({
  display: 'grid',
  gap: '6px',
  border: `1px solid ${color.border}`,
  borderRadius: '6px',
  background: color.surfaceSubtle,
  padding: '8px',
})
const docViewerBar = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  flexWrap: 'wrap',
})
const docViewerName = css({ fontSize: typeScale.xs, color: color.text })
const docViewerControls = css({ display: 'flex', alignItems: 'center', gap: '4px' })
const docViewerStage = css({
  overflow: 'auto',
  maxHeight: '380px',
  borderRadius: '4px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  padding: '6px',
})
const docViewerPdf = css({
  display: 'block',
  width: '100%',
  height: '340px',
  border: 'none',
  transformOrigin: 'top center',
})
const docViewerPdfTall = css({
  height: '65vh',
})
const docViewerModalBody = css({
  display: 'grid',
  gap: '10px',
})
const docViewerModalStage = css({
  overflow: 'auto',
  maxHeight: '70vh',
  borderRadius: '4px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  padding: '6px',
})
const docViewerImg = css({
  display: 'block',
  maxWidth: '100%',
  height: 'auto',
  margin: '0 auto',
  transformOrigin: 'center center',
})

function inferTileBadge(button: ActionButtonSpec): string | undefined {
  if (button.badge?.trim()) {
    return button.badge.trim()
  }
  const appStep = button.actions.find(
    (step): step is Extract<StackAction, { type: 'openE1App' }> => step.type === 'openE1App',
  )
  return appStep?.appId
}

function renderSpringboardTiles(
  block: Extract<StackBlock, { kind: 'actions' }>,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const editor = callbacks.editor
  return (
    <div key={block.id} mix={springboardGrid} role="list" aria-label="EnterpriseOne springboard">
      {block.buttons.map((button) => {
        const visible = button.visible === undefined || evaluatePredicate(button.visible, ctx)
        if (!visible && editor === undefined) {
          return null
        }
        const disabled =
          editor === undefined &&
          (callbacks.busy ||
            (button.disabled !== undefined && evaluatePredicate(button.disabled, ctx)))
        const badge = inferTileBadge(button)
        return (
          <button
            key={button.id}
            type="button"
            disabled={disabled}
            mix={[
              card,
              springboardTile,
              on('click', (event) => {
                if (editor !== undefined) {
                  event.stopPropagation()
                  editor.onSelectAction?.(callbacks.cardId, block.id, button.id)
                  return
                }
                if (callbacks.inspectMode && callbacks.onInspectTarget) {
                  event.preventDefault()
                  event.stopPropagation()
                  callbacks.onInspectTarget({
                    kind: 'action',
                    cardId: callbacks.cardId,
                    blockId: block.id,
                    buttonId: button.id,
                  })
                  return
                }
                callbacks.onRunActions(button.actions)
              }),
            ]}
          >
            <div mix={springboardTop}>
              <Icon name={badge ? 'external' : 'arrowRight'} size={15} color={color.brand} />
              {badge ? <StatusBadge tone="info" icon="info" label={badge} /> : null}
            </div>
            <strong mix={springboardTitle}>{button.label}</strong>
            {button.description ? (
              <span mix={[muted, springboardDesc]}>{button.description}</span>
            ) : null}
          </button>
        )
      })}
      {editor?.onQuickAddButton ? (
        <button
          type="button"
          mix={[
            springboardAddTile,
            on('click', (event) => {
              event.stopPropagation()
              editor.onQuickAddButton?.(callbacks.cardId, block.id)
            }),
          ]}
        >
          + Add tile
        </button>
      ) : null}
    </div>
  )
}

function slaBadgeTone(status: ApprovalSlaStatus): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'breached') {
    return 'danger'
  }
  if (status === 'warning') {
    return 'warning'
  }
  if (status === 'ok') {
    return 'success'
  }
  return 'neutral'
}

function slaBadgeLabel(status: ApprovalSlaStatus, hoursRemaining: number | undefined): string {
  if (status === 'breached') {
    return 'SLA Breached'
  }
  if (hoursRemaining !== undefined) {
    return `${Math.ceil(hoursRemaining)}h SLA left`
  }
  return 'SLA Active'
}

function renderDecisionBadges(
  block: Extract<StackBlock, { kind: 'decisionBar' }>,
  decision: ReturnType<typeof evaluateApprovalDecision>,
): RemixNode {
  const tierLabel = decision.requiredTier
    ? `${decision.requiredTier.label} (${decision.requiredTier.role})`
    : 'Default Tier'
  const showSla = block.showSla !== false && decision.slaStatus !== 'none'
  return (
    <div mix={decisionBadges}>
      <StatusBadge tone="info" icon="info" label={`Tier: ${tierLabel}`} />
      <StatusBadge
        tone={decision.authorized ? 'success' : 'warning'}
        icon={decision.authorized ? 'check' : 'alert'}
        label={decision.authorized ? 'Authorized' : 'Escalation Required'}
      />
      {showSla ? (
        <StatusBadge
          tone={slaBadgeTone(decision.slaStatus)}
          icon="clock"
          label={slaBadgeLabel(decision.slaStatus, decision.hoursRemaining)}
        />
      ) : null}
    </div>
  )
}

function makeDecisionAction(
  binding: string,
  inputs: NonNullable<BlockCallbacks['approvals']>[string]['approveInputs'],
  reasonKey: string,
): StackAction {
  return {
    type: 'callOrchestration',
    binding,
    inputs,
    confirm: true,
    onSuccess: [{ type: 'setState', key: reasonKey, value: '' }],
  }
}

function renderDecisionActions(options: {
  readonly policy: NonNullable<BlockCallbacks['approvals']>[string]
  readonly reasonKey: string
  readonly disabled: boolean
  readonly authorized: boolean
  readonly reasonText: string
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { policy, reasonKey, disabled, authorized, reasonText, callbacks } = options
  const rejectBinding = policy.rejectBinding?.trim() ?? ''
  const requireReason = policy.requireReasonOnReject !== false
  const missingRejectReason = requireReason && reasonText.trim() === ''
  const canReject = rejectBinding !== '' && !missingRejectReason
  return (
    <div mix={decisionActionWrap}>
      <div mix={actionRow}>
        <Button
          size="sm"
          variant="primary"
          disabled={disabled || !authorized}
          onPress={() =>
            callbacks.onRunActions([
              makeDecisionAction(policy.approveBinding, policy.approveInputs, reasonKey),
            ])
          }
        >
          Approve
        </Button>
        {rejectBinding !== '' ? (
          <Button
            size="sm"
            variant="danger"
            disabled={disabled || !authorized || !canReject}
            onPress={() =>
              callbacks.onRunActions([
                makeDecisionAction(
                  rejectBinding,
                  policy.rejectInputs ?? policy.approveInputs,
                  reasonKey,
                ),
              ])
            }
          >
            Reject
          </Button>
        ) : null}
      </div>
      {authorized && rejectBinding !== '' && missingRejectReason ? (
        <p mix={muted}>Enter a justification above to enable Reject.</p>
      ) : null}
    </div>
  )
}

function formatEscalationNote(
  decision: ReturnType<typeof evaluateApprovalDecision>,
  callbacks: BlockCallbacks,
): string | undefined {
  if (decision.authorized || decision.requiredTier === undefined) {
    return undefined
  }
  if (decision.hasAmount) {
    const formatted = formatCellValue(decision.amount, 'currency', {
      localePrefs: callbacks.localePrefs,
    })
    return `Role "${decision.requiredTier.role}" is required to approve ${formatted}.`
  }
  return `Approval requires the "${decision.requiredTier.role}" role (${decision.requiredTier.label}).`
}

export function renderDecisionBarBlock(
  block: Extract<StackBlock, { kind: 'decisionBar' }>,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const policy = callbacks.approvals?.[block.policyId]
  if (policy === undefined) {
    return (
      <Banner
        key={block.id}
        tone="warning"
        headline={`Approval policy "${block.policyId}" not found`}
        guidance="Declare this policy under spec.approvals to enable tier routing and decisions."
      />
    )
  }
  const decision = evaluateApprovalDecision(policy, ctx, {
    submittedAtExpr: block.submittedAtExpr,
  })
  const reasonKey = policy.reasonStateKey?.trim() || `__approval_reason_${block.id}`
  const reasonText = formatDisplayValue(readPath(ctx.state, reasonKey))
  const disabled = callbacks.editor !== undefined || callbacks.busy
  const requireReason = policy.requireReasonOnReject !== false
  const escalationNote = formatEscalationNote(decision, callbacks)

  return (
    <section
      key={block.id}
      aria-label={block.title ?? policy.label}
      data-decision-bar={block.policyId}
      mix={[card, decisionCard]}
    >
      <div mix={decisionHeader}>
        <strong mix={factsTitle}>{block.title ?? policy.label}</strong>
        {renderDecisionBadges(block, decision)}
      </div>
      {escalationNote !== undefined ? <p mix={muted}>{escalationNote}</p> : null}
      <TextAreaField
        id={`decision-reason-${block.id}`}
        label={requireReason ? 'Decision justification (required to reject)' : 'Decision notes'}
        value={reasonText}
        rows={2}
        placeholder="Record approval or rejection rationale for EnterpriseOne audit…"
        disabled={disabled || !decision.authorized}
        onChange={(value) => callbacks.onSetState(reasonKey, value)}
      />
      {renderDecisionActions({
        policy,
        reasonKey,
        disabled,
        authorized: decision.authorized,
        reasonText,
        callbacks,
      })}
    </section>
  )
}

const decisionCard = css({ display: 'grid', gap: '10px', padding: '16px' })
const decisionActionWrap = css({ display: 'grid', gap: '6px' })
const decisionHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  flexWrap: 'wrap',
})
const decisionBadges = css({ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' })

export function renderActionsBlock(
  block: Extract<StackBlock, { kind: 'actions' }>,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  if (block.layout === 'tiles') {
    return renderSpringboardTiles(block, ctx, callbacks)
  }
  return (
    <div key={block.id} mix={actionRow}>
      {block.buttons.map((button) => renderActionButton(block.id, button, ctx, callbacks))}
      {callbacks.editor?.onQuickAddButton ? (
        <span mix={on('click', (event) => event.stopPropagation())}>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => callbacks.editor?.onQuickAddButton?.(callbacks.cardId, block.id)}
          >
            + Add button
          </Button>
        </span>
      ) : null}
    </div>
  )
}
