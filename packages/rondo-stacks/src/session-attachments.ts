import {
  assertNever,
  classifyMediaObjectTextReply,
  downloadMediaObjectFile,
  getMediaObjectText,
  listMediaObjects,
  type MediaObjectDownloadResult,
  type MediaObjectWriteOutcome,
} from '@tamesystems/rondo-host'

import { ATTACHMENT_LOAD_FAILURE_HEADLINE } from './block-viewmodels.ts'
import type { JdeOutcomeStatus } from './classify.ts'
import {
  compileMediaObjectTextIntent,
  compileMediaObjectUploadIntent,
  executeIntent,
} from './durable-write-capability.ts'
import { formatDisplayValue } from './eval.ts'
import { dispatchGuardedJdeWrite } from './guarded-write.ts'
import {
  compileBindingWriteIntent,
  invokeMutation,
  type InvokeBindingReplied,
} from './invoke-binding.ts'
import type { SessionControllerHost } from './session-controller-host.ts'
import {
  isNotFoundAttachmentError,
  readFileAsBase64,
  resolveInputs,
  summarizeInputs,
  validateBinaryAttachment,
  validatePdfBytes,
  withClearedAttachmentPreview,
  type CallAction,
} from './session-helpers.ts'
import type { BindingExpr } from './spec.ts'

// Internal Media Objects (F00165), binary attachment upload, and email summary controller.

export async function loadSessionNativeAttachments(
  host: SessionControllerHost,
  stateKey: string,
  structure: string,
  keyValues: readonly string[],
  preservePreview = false,
): Promise<boolean> {
  const e1 = host.getEnterpriseOne()
  if (host.isDisposed() || e1 === undefined) {
    return false
  }
  const loaded = await host.runWork<boolean>(
    'work',
    async (ticket) => {
      try {
        const [text, items] = await Promise.all([
          getMediaObjectText(e1.client, structure, keyValues).catch((caught: unknown) => {
            if (isNotFoundAttachmentError(caught)) {
              return ''
            }
            throw caught
          }),
          listMediaObjects(e1.client, structure, keyValues).catch((caught: unknown) => {
            if (isNotFoundAttachmentError(caught)) {
              return []
            }
            throw caught
          }),
        ])
        const applied = ticket.commit(() => {
          const payload = {
            text,
            attachments: items.map((item) => ({
              sequence: item.sequence,
              name: item.name,
              type: item.type,
              url: item.link,
            })),
          }
          const state = host.getState()
          host.setStateRecord(
            preservePreview
              ? { ...state, [stateKey]: payload }
              : withClearedAttachmentPreview(state, stateKey, payload),
          )
          host.notify()
          return true
        })
        return applied === true
      } catch (caught: unknown) {
        ticket.commit(() => {
          host.setStateRecord(withClearedAttachmentPreview(host.getState(), stateKey, undefined))
          host.setNotice({
            status: 'failure',
            headline: ATTACHMENT_LOAD_FAILURE_HEADLINE,
            guidance: caught instanceof Error ? caught.message : String(caught),
          })
          host.notify()
        })
        return false
      }
    },
    { advanceRunSeq: false, onRejected: () => false },
  )
  return loaded === true
}

function mapMediaObjectOutcome(
  classified: MediaObjectWriteOutcome,
  defaultSuccess: string,
  defaultFailure: string,
  defaultUnknown: string,
): { readonly status: JdeOutcomeStatus; readonly message: string } {
  switch (classified.outcome) {
    case 'confirmed':
      return { status: 'success', message: classified.message ?? defaultSuccess }
    case 'rejected':
      return { status: 'failure', message: classified.message ?? defaultFailure }
    case 'uncertain':
      return { status: 'unknown', message: classified.message ?? defaultUnknown }
    default:
      return assertNever(classified.outcome)
  }
}

export async function addSessionNativeAttachmentNote(
  host: SessionControllerHost,
  stateKey: string,
  structure: string,
  keyValues: readonly string[],
  text: string,
  draftKey?: string,
): Promise<boolean> {
  const e1 = host.getEnterpriseOne()
  const trimmed = text.trim()
  if (host.isDisposed() || e1 === undefined || trimmed === '') {
    return false
  }
  const intent = compileMediaObjectTextIntent({
    moStructure: structure,
    moKey: keyValues,
    inputText: trimmed,
  })
  const result = await dispatchGuardedJdeWrite(host, {
    bindingKey: `mo-note:${structure}`,
    orchestration: `F00165:${structure}`,
    label: 'Save attachment note',
    mode: 'mutation',
    inputsSummary: `${structure}(${keyValues.join('|')})`,
    failureHeadline: 'Could not save attachment note',
    intent,
    invoke: async (attempt, ticket) => {
      const activeE1 = ticket.e1 ?? e1
      const executed = await executeIntent(attempt, {
        client: activeE1.client,
        expectedKind: 'moText',
        effectMode: host.env.effectMode,
      })
      if (executed.kind !== 'moText') {
        throw new Error(`Unexpected write intent kind "${executed.kind}" for Media Object text.`)
      }
      return executed.reply
    },
    classifyResult: (reply) =>
      mapMediaObjectOutcome(
        classifyMediaObjectTextReply(reply),
        'Attachment note saved.',
        'JD Edwards rejected the attachment note.',
        'JD Edwards did not confirm saving the attachment note.',
      ),
  })
  if (!result.ok) {
    return false
  }
  host.resourceCache.invalidate(`mo:${structure}:${keyValues.join('|')}`)
  if (draftKey !== undefined && draftKey !== '') {
    host.setStateRecord({
      ...host.getState(),
      [draftKey]: '',
      [`__mo_composer_${stateKey}`]: false,
      [`__mo_note_added_${stateKey}`]: Date.now(),
    })
  }
  return await loadSessionNativeAttachments(host, stateKey, structure, keyValues, true)
}

export async function uploadSessionNativeAttachmentFile(
  host: SessionControllerHost,
  stateKey: string,
  structure: string,
  keyValues: readonly string[],
  file: { readonly fileName: string; readonly mimeType: string; readonly bytes: Uint8Array },
): Promise<boolean> {
  const e1 = host.getEnterpriseOne()
  if (host.isDisposed() || e1 === undefined) {
    return false
  }
  const intent = compileMediaObjectUploadIntent({
    moStructure: structure,
    moKey: keyValues,
    fileName: file.fileName,
    mimeType: file.mimeType,
    bytes: file.bytes,
  })
  const result = await dispatchGuardedJdeWrite(host, {
    bindingKey: `mo-upload:${structure}`,
    orchestration: `F00165:${structure}`,
    label: `Upload ${file.fileName}`,
    mode: 'mutation',
    inputsSummary: `${structure}(${keyValues.join('|')}) · ${file.fileName}`,
    failureHeadline: 'Could not upload attachment',
    intent,
    invoke: async (attempt, ticket) => {
      const activeE1 = ticket.e1 ?? e1
      const executed = await executeIntent(attempt, {
        client: activeE1.client,
        mediaUploadBytes: file.bytes,
        expectedKind: 'moUpload',
        effectMode: host.env.effectMode,
      })
      if (executed.kind !== 'moUpload') {
        throw new Error(`Unexpected write intent kind "${executed.kind}" for Media Object upload.`)
      }
      return executed.result
    },
    classifyResult: (uploaded) =>
      mapMediaObjectOutcome(
        uploaded,
        `Uploaded "${file.fileName}".`,
        'JD Edwards rejected the attachment upload.',
        'JD Edwards did not confirm the attachment upload.',
      ),
  })
  if (!result.ok) {
    return false
  }
  host.resourceCache.invalidate(`mo:${structure}:${keyValues.join('|')}`)
  const refreshed = await loadSessionNativeAttachments(host, stateKey, structure, keyValues)
  host.setNotice({
    status: 'success',
    headline: 'Attachment uploaded',
    guidance: `Uploaded "${file.fileName}" directly to JD Edwards Media Objects.`,
  })
  host.notify()
  return refreshed
}

export async function downloadSessionNativeAttachmentFile(
  host: SessionControllerHost,
  stateKey: string,
  structure: string,
  keyValues: readonly string[],
  sequence: number,
  fileName?: string,
): Promise<MediaObjectDownloadResult | undefined> {
  const e1 = host.getEnterpriseOne()
  if (host.isDisposed() || e1 === undefined) {
    return undefined
  }
  return await host.runWork<MediaObjectDownloadResult | undefined>(
    'work',
    async (ticket) => {
      try {
        const downloaded = await downloadMediaObjectFile(e1.client, {
          moStructure: structure,
          moKey: keyValues,
          sequence,
          fileName,
        })
        return ticket.commit(() => {
          host.revokePreviewBlobUrl(stateKey)
          const isPdf =
            downloaded.mimeType.toLowerCase().includes('pdf') ||
            downloaded.fileName.toLowerCase().endsWith('.pdf')
          const previewError = isPdf ? validatePdfBytes(downloaded.bytes) : undefined
          let previewUrl: string | undefined
          if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            previewUrl = URL.createObjectURL(
              new Blob([Uint8Array.from(downloaded.bytes)], { type: downloaded.mimeType }),
            )
            host.previewBlobUrls.set(stateKey, previewUrl)
          }
          host.setStateRecord({
            ...host.getState(),
            [`__mo_preview_${stateKey}`]: {
              sequence: downloaded.sequence,
              fileName: downloaded.fileName,
              mimeType: downloaded.mimeType,
              dataUri: downloaded.dataUri,
              previewUrl,
              previewError,
              byteLength: downloaded.bytes.byteLength,
            },
          })
          host.notify()
          return downloaded
        })
      } catch (caught: unknown) {
        const rawErr = caught instanceof Error ? caught.message : String(caught)
        const errMsg = /only support json/i.test(rawErr)
          ? 'Binary Media Object downloads are not supported directly through the EnterpriseOne Classic Page JSON proxy. Use a file-enabled orchestration or open the attachment in EnterpriseOne.'
          : rawErr
        ticket.commit(() => {
          host.setStateRecord({
            ...host.getState(),
            [`__mo_preview_${stateKey}`]: {
              sequence,
              fileName: fileName ?? `Attachment #${sequence}`,
              mimeType: 'application/pdf',
              dataUri: '',
              previewError: errMsg,
            },
          })
          host.notify()
        })
        return undefined
      }
    },
    { advanceRunSeq: false, onRejected: () => undefined },
  )
}

export async function uploadSessionBinaryAttachment(
  host: SessionControllerHost,
  options: {
    readonly uploadBinding: string
    readonly refreshBinding: string
    readonly inputs: Readonly<Record<string, BindingExpr>>
    readonly targetStateKey: string
    readonly file: File
    readonly acceptedFileTypes?: readonly string[] | undefined
    readonly maxFileSizeMb?: number | undefined
  },
): Promise<void> {
  const spec = host.getSpec()
  if (host.isDisposed() || spec === undefined || host.getEnterpriseOne() === undefined) {
    return
  }
  const validationErr = validateBinaryAttachment(
    options.file,
    options.acceptedFileTypes,
    options.maxFileSizeMb,
  )
  if (validationErr !== undefined) {
    host.setNotice({
      status: 'failure',
      headline: 'Attachment rejected',
      guidance: validationErr,
    })
    host.notify()
    return
  }
  const binding = spec.orchestrations[options.uploadBinding]
  if (binding === undefined) {
    return
  }
  const startBranch = host.getActiveBranchPlant?.()
  const contentBase64 = await readFileAsBase64(options.file)
  if (
    host.isDisposed() ||
    host.getSpec() !== spec ||
    host.getActiveBranchPlant?.() !== startBranch
  ) {
    return
  }
  const resolvedBase = resolveInputs(options.inputs, host.context())
  const uploadAction: CallAction = {
    type: 'callOrchestration',
    binding: options.uploadBinding,
    inputs: {
      ...Object.fromEntries(
        Object.entries(resolvedBase).map(([k, v]) => [k, formatDisplayValue(v)]),
      ),
      File_Name: options.file.name,
      Mime_Type: options.file.type || 'application/octet-stream',
      Size_Bytes: options.file.size,
      Content_Base64: contentBase64,
    },
    confirm: binding.mode === 'mutation',
    onSuccess: [
      {
        type: 'callOrchestration',
        binding: options.refreshBinding,
        inputs: options.inputs,
        targetStateKey: options.targetStateKey,
      },
    ],
  }
  await host.runActions([uploadAction])
}

export async function sendSessionEmailSummary(
  host: SessionControllerHost,
  bindingKey: string,
  inputs: Readonly<Record<string, string>>,
): Promise<boolean> {
  const spec = host.getSpec()
  const e1 = host.getEnterpriseOne()
  if (host.isDisposed() || spec === undefined || e1 === undefined) {
    return false
  }
  const binding = spec.orchestrations[bindingKey]
  if (binding === undefined) {
    return false
  }
  if (binding.mode !== 'mutation') {
    host.setNotice({
      status: 'failure',
      headline: 'Could not send summary email',
      guidance: `Summary email binding "${binding.name}" must use mode "mutation"; nothing was sent.`,
    })
    host.notify()
    return false
  }
  const intent = compileBindingWriteIntent(binding, inputs)
  const result = await dispatchGuardedJdeWrite<InvokeBindingReplied>(host, {
    bindingKey,
    orchestration: binding.name,
    label: binding.label ?? binding.name,
    mode: binding.mode,
    inputsSummary: summarizeInputs(inputs),
    resolvedInputs: inputs,
    intent,
    failureHeadline: 'Could not send summary email',
    invoke: async (attempt, ticket) => {
      const activeE1 = ticket.e1 ?? e1
      const invoked = await invokeMutation(activeE1, binding, attempt, {
        effectMode: host.env.effectMode,
      })
      if (invoked.kind === 'thrown') {
        throw invoked.error
      }
      ticket.commit(() => {
        host.setLastResponse(invoked.reply)
      })
      return invoked
    },
    classifyResult: (invoked) => invoked.outcome,
    formatSuccessNotice: (_invoked, message) => ({
      headline: 'Summary email sent',
      guidance: message,
    }),
  })
  return result.ok
}
