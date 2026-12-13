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
  const composerKey = `__mo_composer_${stateKey}`
  const isOpen = readPath(ctx.state, composerKey) === true || draftText.trim() !== ''
  const canSave = !disabled && draftText.trim() !== ''
  if (!isOpen) {
    return (
      <div mix={attachComposerCollapsed}>
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          onPress={() => callbacks.onSetState(composerKey, true)}
        >
          <Icon name="plus" size={13} />
          Add note
        </Button>
      </div>
    )
  }
  return (
    <div mix={attachComposer}>
      <TextAreaField
        id={`attach-note-${block.id}`}
        label="Add note"
        value={draftText}
        rows={2}
        placeholder="Record a note in JD Edwards…"
        disabled={disabled}
        onChange={(value) => callbacks.onSetState(draftKey, value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && canSave) {
            event.preventDefault()
            handleSave()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            callbacks.onSetState(composerKey, false)
          }
        }}
      />
      <div mix={attachComposerActions}>
        <span mix={attachShortcutHint}>⌘↵ to save</span>
        <div mix={attachComposerBtns}>
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onPress={() => {
              callbacks.onSetState(draftKey, '')
              callbacks.onSetState(composerKey, false)
            }}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            variant={canSave ? 'primary' : 'secondary'}
            disabled={!canSave}
            onPress={handleSave}
          >
            Save note
          </Button>
        </div>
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
  readonly previewUrl?: string | undefined
  readonly previewError?: string | undefined
  readonly byteLength?: number | undefined
  readonly sequence?: number | undefined
}

function isSafePreviewUri(uri: string): boolean {
  return (
    uri.startsWith('data:application/pdf;') ||
    uri.startsWith('data:image/') ||
    uri.startsWith('blob:')
  )
}

function optionalSafeUri(raw: unknown): string | undefined {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  return trimmed !== '' && isSafePreviewUri(trimmed) ? trimmed : undefined
}

function nonEmptyString(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined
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
  const uri = optionalSafeUri(rec['dataUri'])
  const previewError = nonEmptyString(rec['previewError'])
  if (uri === undefined && previewError === undefined) {
    return undefined
  }
  return {
    fileName: nonEmptyString(rec['fileName']) ?? 'Attachment',
    mimeType: nonEmptyString(rec['mimeType']) ?? 'application/octet-stream',
    dataUri: uri ?? '',
    previewUrl: optionalSafeUri(rec['previewUrl']),
    previewError,
    byteLength: typeof rec['byteLength'] === 'number' ? rec['byteLength'] : undefined,
    sequence: typeof rec['sequence'] === 'number' ? rec['sequence'] : undefined,
  }
}

interface ParsedNoteEntry {
  readonly header?: string | undefined
  readonly body: string
}

function parseAttachmentNoteEntries(noteText: string): ParsedNoteEntry[] {
  const chunks = noteText
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
  return chunks.map((chunk) => {
    const lines = chunk.split('\n')
    const first = lines[0]?.trim() ?? ''
    if (lines.length >= 2 && first.startsWith('[') && first.endsWith(']')) {
      return { header: first.slice(1, -1).trim(), body: lines.slice(1).join('\n').trim() }
    }
    return { body: chunk }
  })
}

function renderAttachmentNotes(
  noteEntries: readonly ParsedNoteEntry[],
  justAdded: boolean,
): RemixNode {
  if (noteEntries.length === 0) {
    return null
  }
  return (
    <div mix={noteListWrap}>
      {noteEntries.map((entry, idx) => {
        const isNewest = justAdded && idx === noteEntries.length - 1
        return (
          <div key={`note-${idx}`} mix={[noteEntryCard, isNewest ? noteEntryCardFresh : undefined]}>
            <div mix={noteCardHeader}>
              <span mix={noteCardEyebrow}>
                <Icon name="file" size={12} color={color.textSecondary} />
                <span>{entry.header ?? 'EnterpriseOne text note'}</span>
              </span>
              {isNewest ? <span mix={noteFreshPill}>Saved</span> : null}
            </div>
            <p mix={noteEntryBody}>{entry.body}</p>
          </div>
        )
      })}
    </div>
  )
}

function formatAttachmentBytes(bytes: number | undefined): string | undefined {
  if (bytes === undefined || bytes <= 0) {
    return undefined
  }
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function fileExtensionBadge(fileName: string): {
  readonly label: string
  readonly tone: 'pdf' | 'img' | 'other'
} {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.pdf')) {
    return { label: 'PDF', tone: 'pdf' }
  }
  if (/\.(png|jpe?g|gif|webp|bmp|svg)$/.test(lower)) {
    return { label: 'IMG', tone: 'img' }
  }
  const ext = lower.includes('.') ? lower.split('.').pop()?.toUpperCase().slice(0, 4) : undefined
  return { label: ext || 'FILE', tone: 'other' }
}

function renderDocumentErrorFallback(options: {
  readonly preview: InlinePreviewState
  readonly onRetry?: (() => void) | undefined
}): RemixNode {
  const { preview, onRetry } = options
  const downloadHref = preview.previewUrl ?? preview.dataUri
  return (
    <div mix={docErrorBox} role="alert">
      <div mix={docErrorHead}>
        <Icon name="alert" size={16} color={color.dangerText} />
        <strong mix={docErrorTitle}>Could not preview this document</strong>
      </div>
      <p mix={docErrorMsg}>{preview.previewError}</p>
      <div mix={docErrorActions}>
        {onRetry ? (
          <Button size="sm" variant="secondary" onPress={onRetry}>
            <Icon name="rotate" size={12} />
            Retry
          </Button>
        ) : null}
        {downloadHref !== '' ? (
          <a href={downloadHref} download={preview.fileName} mix={docToolBtn}>
            <Icon name="download" size={12} />
            <span>Download</span>
          </a>
        ) : null}
      </div>
    </div>
  )
}

function renderPdfStage(
  preview: InlinePreviewState,
  src: string,
  zoom: number,
  rotation: number,
  tall: boolean,
): RemixNode {
  const frameStyle = tall
    ? {
        width: `${zoom}%`,
        minWidth: '100%',
        transform: rotation !== 0 ? `rotate(${rotation}deg)` : undefined,
        margin: rotation % 180 !== 0 ? '80px auto' : undefined,
      }
    : undefined
  const iframeStyle = tall ? { height: `${Math.round((560 * zoom) / 100) + 12}px` } : undefined
  return (
    <div mix={[docPageFrame, tall ? docPageFrameModal : undefined]} style={frameStyle}>
      <iframe
        src={`${src}#toolbar=0&navpanes=0&scrollbar=0&view=Fit`}
        title={`Inline PDF preview of ${preview.fileName}`}
        aria-label={`Inline PDF preview of ${preview.fileName}`}
        mix={[docViewerPdf, tall ? docViewerPdfTall : undefined]}
        style={iframeStyle}
      />
    </div>
  )
}

function renderDocumentStage(options: {
  readonly preview: InlinePreviewState
  readonly isPdf: boolean
  readonly zoom: number
  readonly rotation: number
  readonly tall?: boolean | undefined
  readonly onRetry?: (() => void) | undefined
}): RemixNode {
  const { preview, isPdf, zoom, rotation, tall = false, onRetry } = options
  if (preview.previewError !== undefined) {
    return renderDocumentErrorFallback({ preview, onRetry })
  }
  const src = preview.previewUrl ?? preview.dataUri
  if (isPdf) {
    return renderPdfStage(preview, src, zoom, rotation, tall)
  }
  const imgStyle =
    zoom !== 100 || rotation !== 0
      ? { transform: `scale(${zoom / 100}) rotate(${rotation}deg)` }
      : undefined
  return (
    <div mix={docPageFrame}>
      <img
        src={src}
        alt={`Inline preview of ${preview.fileName}`}
        mix={docViewerImg}
        style={imgStyle}
      />
    </div>
  )
}

function renderViewerTransformTools(options: {
  readonly zoom: number
  readonly rotation: number
  readonly zoomKey: string
  readonly rotKey: string
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { zoom, rotation, zoomKey, rotKey, callbacks } = options
  return (
    <div mix={docToolGroup}>
      <button
        type="button"
        aria-label="Zoom out"
        title="Zoom out"
        mix={[
          docToolIconBtn,
          on('click', () => callbacks.onSetState(zoomKey, Math.max(50, zoom - 25))),
        ]}
      >
        −
      </button>
      <button
        type="button"
        title="Reset zoom and rotation"
        mix={[
          docToolZoomBtn,
          on('click', () => {
            callbacks.onSetState(zoomKey, 100)
            callbacks.onSetState(rotKey, 0)
          }),
        ]}
      >
        {`${zoom}%`}
      </button>
      <button
        type="button"
        aria-label="Zoom in"
        title="Zoom in"
        mix={[
          docToolIconBtn,
          on('click', () => callbacks.onSetState(zoomKey, Math.min(200, zoom + 25))),
        ]}
      >
        +
      </button>
      <button
        type="button"
        title="Rotate 90° clockwise"
        mix={[docToolBtn, on('click', () => callbacks.onSetState(rotKey, (rotation + 90) % 360))]}
      >
        <Icon name="rotate" size={12} />
        <span>Rotate</span>
      </button>
    </div>
  )
}

function isPdfPreview(preview: InlinePreviewState): boolean {
  return (
    preview.mimeType.toLowerCase().includes('pdf') ||
    preview.dataUri.startsWith('data:application/pdf;') ||
    preview.fileName.toLowerCase().endsWith('.pdf')
  )
}

function renderFileBadge(fileName: string): RemixNode {
  const badge = fileExtensionBadge(fileName)
  return (
    <span
      mix={[
        fileBadgeBase,
        badge.tone === 'pdf' ? fileBadgePdf : undefined,
        badge.tone === 'img' ? fileBadgeImg : undefined,
      ]}
    >
      {badge.label}
    </span>
  )
}

function renderExpandedDocumentModal(options: {
  readonly preview: InlinePreviewState
  readonly isPdf: boolean
  readonly zoom: number
  readonly rotation: number
  readonly zoomKey: string
  readonly rotKey: string
  readonly modalKey: string
  readonly downloadHref: string
  readonly sizeLabel: string | undefined
  readonly callbacks: BlockCallbacks
  readonly onRetry?: (() => void) | undefined
}): RemixNode {
  const {
    preview,
    isPdf,
    zoom,
    rotation,
    zoomKey,
    rotKey,
    modalKey,
    downloadHref,
    sizeLabel,
    callbacks,
    onRetry,
  } = options
  return (
    <ModalDialog
      title={preview.fileName}
      size="xl"
      onCancel={() => callbacks.onSetState(modalKey, false)}
    >
      <div mix={docViewerModalBody}>
        <div mix={docModalToolbar}>
          <div mix={docModalMeta}>
            {renderFileBadge(preview.fileName)}
            {sizeLabel ? <span mix={docSizeLabel}>{sizeLabel}</span> : null}
          </div>
          <div mix={docViewerControls}>
            {renderViewerTransformTools({ zoom, rotation, zoomKey, rotKey, callbacks })}
            {downloadHref !== '' ? (
              <a
                href={downloadHref}
                download={preview.fileName}
                title={`Download ${preview.fileName}`}
                mix={docToolBtn}
              >
                <Icon name="download" size={12} />
                <span>Download</span>
              </a>
            ) : null}
          </div>
        </div>
        <div mix={docViewerModalStage}>
          {renderDocumentStage({ preview, isPdf, zoom, rotation, tall: true, onRetry })}
        </div>
      </div>
    </ModalDialog>
  )
}

function renderInlineDocumentViewer(options: {
  readonly preview: InlinePreviewState
  readonly stateKey: string
  readonly ctx: EvalContext
  readonly callbacks: BlockCallbacks
  readonly onRetry?: (() => void) | undefined
}): RemixNode {
  const { preview, stateKey, ctx, callbacks, onRetry } = options
  const zoomKey = `__mo_zoom_${stateKey}`
  const rotKey = `__mo_rot_${stateKey}`
  const modalKey = `__mo_modal_${stateKey}`
  const rawZoom = readPath(ctx.state, zoomKey)
  const zoom = typeof rawZoom === 'number' && rawZoom >= 50 && rawZoom <= 200 ? rawZoom : 100
  const rawRot = readPath(ctx.state, rotKey)
  const rotation = typeof rawRot === 'number' ? rawRot % 360 : 0
  const expanded = readPath(ctx.state, modalKey) === true
  const isPdf = isPdfPreview(preview)
  const downloadHref = preview.previewUrl ?? preview.dataUri
  const sizeLabel = formatAttachmentBytes(preview.byteLength)

  return (
    <>
      <div mix={docViewerAttached} data-doc-viewer={stateKey}>
        {preview.previewError === undefined ? (
          <div mix={docSlimBar}>
            <span mix={docSizeLabel}>{sizeLabel ?? 'Ready to view'}</span>
            <div mix={docViewerControls}>
              {!isPdf
                ? renderViewerTransformTools({ zoom, rotation, zoomKey, rotKey, callbacks })
                : null}
              {downloadHref !== '' ? (
                <a
                  href={downloadHref}
                  download={preview.fileName}
                  title={`Download ${preview.fileName}`}
                  mix={docToolBtn}
                >
                  <Icon name="download" size={12} />
                  <span>Download</span>
                </a>
              ) : null}
              <button
                type="button"
                mix={[docToolBtn, on('click', () => callbacks.onSetState(modalKey, true))]}
              >
                <Icon name="external" size={12} />
                <span>Expand</span>
              </button>
            </div>
          </div>
        ) : null}
        <div mix={docViewerStage}>
          {renderDocumentStage({ preview, isPdf, zoom, rotation, onRetry })}
        </div>
      </div>
      {expanded
        ? renderExpandedDocumentModal({
            preview,
            isPdf,
            zoom,
            rotation,
            zoomKey,
            rotKey,
            modalKey,
            downloadHref,
            sizeLabel,
            callbacks,
            onRetry,
          })
        : null}
    </>
  )
}

function isPreviewForItem(
  preview: InlinePreviewState | undefined,
  item: ReturnType<typeof selectAttachmentsViewModel>['items'][number],
): boolean {
  if (preview === undefined) {
    return false
  }
  return (
    (item.sequence !== undefined && preview.sequence === item.sequence) ||
    preview.fileName === item.name
  )
}

function renderAttachmentRow(options: {
  readonly item: ReturnType<typeof selectAttachmentsViewModel>['items'][number]
  readonly index: number
  readonly nativeMo: Extract<StackBlock, { kind: 'attachments' }>['mediaObject']
  readonly canPreviewBinary: boolean
  readonly activePreview: InlinePreviewState | undefined
  readonly stateKey: string
  readonly ctx: EvalContext
  readonly disabled: boolean
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const {
    item,
    index,
    nativeMo,
    canPreviewBinary,
    activePreview,
    stateKey,
    ctx,
    disabled,
    callbacks,
  } = options
  const seq = item.sequence
  const isViewing = isPreviewForItem(activePreview, item)
  const triggerPreview =
    nativeMo !== undefined && seq !== undefined
      ? () => {
          const keys = nativeMo.keyInputs.map((expr) => evaluateText(expr, ctx))
          callbacks.onPreviewNativeAttachment?.(stateKey, nativeMo.structure, keys, seq, item.name)
        }
      : undefined
  return (
    <li key={`${item.name}-${index}`} mix={[attachItem, isViewing ? attachItemActive : undefined]}>
      <div mix={[attachItemRow, isViewing ? attachItemRowActive : undefined]}>
        <div mix={attachItemMain}>
          {renderFileBadge(item.name)}
          {item.url ? (
            <a href={item.url} target="_blank" rel="noopener noreferrer" mix={attachLink}>
              <span>{item.name}</span>
              <Icon name="external" size={12} />
            </a>
          ) : (
            <span mix={attachFileName} title={item.name}>
              {item.name}
            </span>
          )}
        </div>
        {canPreviewBinary && triggerPreview ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onPress={() => {
              if (isViewing) {
                callbacks.onClearAttachmentPreview?.(stateKey)
                return
              }
              triggerPreview()
            }}
          >
            {isViewing ? 'Hide preview' : 'Preview'}
          </Button>
        ) : null}
      </div>
      {isViewing && activePreview !== undefined
        ? renderInlineDocumentViewer({
            preview: activePreview,
            stateKey,
            ctx,
            callbacks,
            onRetry: triggerPreview,
          })
        : null}
    </li>
  )
}

function renderAttachmentItemsList(options: {
  readonly items: ReturnType<typeof selectAttachmentsViewModel>['items']
  readonly nativeMo: Extract<StackBlock, { kind: 'attachments' }>['mediaObject']
  readonly allowInlinePreview: boolean
  readonly activePreview: InlinePreviewState | undefined
  readonly stateKey: string
  readonly ctx: EvalContext
  readonly disabled: boolean
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { items, nativeMo, allowInlinePreview, activePreview, stateKey, ctx, disabled, callbacks } =
    options
  if (items.length === 0) {
    return null
  }
  const canPreviewBinary =
    allowInlinePreview &&
    nativeMo !== undefined &&
    callbacks.onPreviewNativeAttachment !== undefined
  return (
    <ul mix={attachList}>
      {items.map((item, index) =>
        renderAttachmentRow({
          item,
          index,
          nativeMo,
          canPreviewBinary,
          activePreview,
          stateKey,
          ctx,
          disabled,
          callbacks,
        }),
      )}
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

function attachmentSummaryLabel(noteCount: number, fileCount: number): string | undefined {
  const parts: string[] = []
  if (noteCount > 0) {
    parts.push(`${noteCount} ${noteCount === 1 ? 'note' : 'notes'}`)
  }
  if (fileCount > 0) {
    parts.push(`${fileCount} ${fileCount === 1 ? 'file' : 'files'}`)
  }
  return parts.length > 0 ? parts.join(' · ') : undefined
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
  const noteEntries = parseAttachmentNoteEntries(noteText)
  const noteAddedAt = readPath(ctx.state, `__mo_note_added_${stateKey}`)
  const justAddedNote = typeof noteAddedAt === 'number' && Date.now() - noteAddedAt < 60_000
  const hasData = noteEntries.length > 0 || items.length > 0
  const allowInlinePreview = block.preview === 'inline' || block.preview === 'split'
  const activePreview = allowInlinePreview ? readInlinePreview(ctx.state, stateKey) : undefined
  const previewMatchedItem =
    activePreview !== undefined &&
    items.some(
      (it) =>
        (it.sequence !== undefined && activePreview.sequence === it.sequence) ||
        activePreview.fileName === it.name,
    )
  const summaryLabel = attachmentSummaryLabel(noteEntries.length, items.length)

  return (
    <section key={block.id} aria-label={block.title} mix={[card, attachCard]}>
      <div mix={attachHeader}>
        <div mix={attachHeaderTitleGroup}>
          <h3 mix={factsTitle}>{block.title}</h3>
          {summaryLabel ? <span mix={attachSummaryPill}>{summaryLabel}</span> : null}
        </div>
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled}
          onPress={() => triggerAttachmentRefresh(block, stateKey, ctx, callbacks)}
        >
          <Icon name="rotate" size={12} />
          {loaded === undefined ? 'Load attachments' : 'Refresh'}
        </Button>
      </div>
      <div mix={docViewerCol}>
        {renderAttachmentNotes(noteEntries, justAddedNote)}
        {renderAttachmentItemsList({
          items,
          nativeMo: block.mediaObject,
          allowInlinePreview,
          activePreview,
          stateKey,
          ctx,
          disabled,
          callbacks,
        })}
        {activePreview !== undefined && !previewMatchedItem
          ? renderInlineDocumentViewer({ preview: activePreview, stateKey, ctx, callbacks })
          : null}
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
    </section>
  )
}

const attachHeaderTitleGroup = css({
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: '8px',
  minWidth: 0,
})
const attachSummaryPill = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  borderRadius: '999px',
  padding: '2px 8px',
  whiteSpace: 'nowrap',
})
const noteListWrap = css({
  display: 'grid',
  gap: '8px',
  minWidth: 0,
})
const noteEntryCard = css({
  display: 'grid',
  gap: '4px',
  padding: '9px 12px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  minWidth: 0,
})
const noteEntryCardFresh = css({
  background: color.successTint,
  borderColor: `color-mix(in srgb, ${color.successText} 35%, transparent)`,
})
const noteCardHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const noteCardEyebrow = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
})
const noteFreshPill = css({
  fontSize: typeScale.xxs,
  fontWeight: 700,
  color: color.successText,
  background: color.surface,
  border: `1px solid color-mix(in srgb, ${color.successText} 30%, transparent)`,
  borderRadius: '999px',
  padding: '1px 6px',
})
const noteEntryBody = css({
  margin: 0,
  fontSize: typeScale.xs,
  lineHeight: 1.5,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  color: color.text,
})
const attachItemActive = css({
  borderColor: color.brand,
})
const attachItemRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '7px 10px',
  minWidth: 0,
  transition: 'background-color 120ms ease',
  '&:hover': { background: color.surfaceSubtle },
})
const attachItemRowActive = css({
  background: color.brandTint,
  '&:hover': { background: color.brandTint },
})
const attachItemMain = css({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  minWidth: 0,
  flex: '1 1 auto',
})
const attachFileName = css({
  fontWeight: 600,
  color: color.text,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const attachComposerCollapsed = css({
  display: 'flex',
  alignItems: 'center',
  paddingTop: '4px',
  borderTop: `1px solid ${color.border}`,
})
const attachComposerActions = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  flexWrap: 'wrap',
})
const attachShortcutHint = css({
  fontSize: typeScale.xxs,
  color: color.textSecondary,
})
const attachComposerBtns = css({
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
})
const fileBadgeBase = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '2px 6px',
  borderRadius: '4px',
  fontSize: typeScale.xxs,
  fontWeight: 700,
  letterSpacing: '0.03em',
  flexShrink: 0,
  background: color.surfaceSubtle,
  color: color.textSecondary,
  border: `1px solid ${color.border}`,
})
const fileBadgePdf = css({
  background: color.dangerTint,
  color: color.dangerText,
  borderColor: `color-mix(in srgb, ${color.dangerText} 25%, transparent)`,
})
const fileBadgeImg = css({
  background: color.brandTint,
  color: color.brandHover,
  borderColor: `color-mix(in srgb, ${color.brand} 25%, transparent)`,
})
const docViewerCol = css({ display: 'grid', gap: '10px', minWidth: 0 })
const docViewerAttached = css({
  display: 'grid',
  gap: 0,
  borderTop: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  minWidth: 0,
})
const docSlimBar = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '6px 10px',
  borderBottom: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  flexWrap: 'wrap',
})
const docSizeLabel = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
  whiteSpace: 'nowrap',
})
const docViewerControls = css({
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: '4px',
})
const docToolGroup = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '2px',
  marginRight: '4px',
})
const docToolBtn = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  height: '26px',
  padding: '0 8px',
  borderRadius: '5px',
  border: `1px solid transparent`,
  background: 'transparent',
  color: color.brand,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  textDecoration: 'none',
  cursor: 'pointer',
  transition: 'background-color 120ms ease, border-color 120ms ease',
  '&:hover': { background: color.surface, borderColor: color.border },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const docToolIconBtn = css({
  appearance: 'none',
  margin: 0,
  width: '26px',
  height: '26px',
  borderRadius: '5px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.text,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle, borderColor: color.borderStrong },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const docToolZoomBtn = css({
  appearance: 'none',
  margin: 0,
  height: '26px',
  padding: '0 7px',
  borderRadius: '5px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  fontVariantNumeric: 'tabular-nums',
  cursor: 'pointer',
  '&:hover': { background: color.surface, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const docModalToolbar = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  flexWrap: 'wrap',
  paddingBottom: '8px',
  borderBottom: `1px solid ${color.border}`,
})
const docModalMeta = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
})
const docViewerStage = css({
  padding: '8px',
  background: color.surfaceSubtle,
  overflow: 'hidden',
})
const docPageFrame = css({
  borderRadius: '5px',
  overflow: 'hidden',
  background: color.surface,
  border: `1px solid ${color.border}`,
  transformOrigin: 'center center',
})
const docPageFrameModal = css({
  margin: '0 auto',
})
const docViewerPdf = css({
  display: 'block',
  width: 'calc(100% + 12px)',
  height: '352px',
  margin: '-6px',
  border: 'none',
  background: color.surface,
})
const docViewerPdfTall = css({
  margin: '-6px',
  width: 'calc(100% + 12px)',
  height: '572px',
})
const docViewerModalBody = css({
  display: 'grid',
  gap: '10px',
  minWidth: 0,
})
const docViewerModalStage = css({
  overflow: 'auto',
  height: '68vh',
  padding: '10px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const docErrorBox = css({
  display: 'grid',
  gap: '8px',
  padding: '18px 16px',
  borderRadius: '6px',
  background: color.surface,
  border: `1px solid color-mix(in srgb, ${color.dangerText} 28%, transparent)`,
})
const docErrorHead = css({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
})
const docErrorTitle = css({
  fontSize: typeScale.sm,
  color: color.text,
})
const docErrorMsg = css({
  margin: 0,
  fontSize: typeScale.xs,
  lineHeight: 1.45,
  color: color.textSecondary,
})
const docErrorActions = css({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  flexWrap: 'wrap',
  paddingTop: '2px',
})
const docViewerImg = css({
  display: 'block',
  maxWidth: '100%',
  height: 'auto',
  margin: '0 auto',
  padding: '8px',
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
