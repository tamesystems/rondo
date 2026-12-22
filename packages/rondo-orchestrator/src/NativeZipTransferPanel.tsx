import { css, type Handle } from 'remix/component'
import { assert, isOutcomeUnknownError } from '@tamesystems/rondo-host'
import {
  compileStudioImportCommitIntent,
  compileStudioImportStageIntent,
  runStudioDurableIntent,
} from '@tamesystems/rondo-stacks/core'
import * as ui from '@tamesystems/rondo-ui'
import type { LifecycleModalProps as Props } from './LifecycleModal.tsx'
import {
  evaluateNativeZipImportGuard,
  resolveCategoryExportTargets,
  STUDIO_ZIP_TRANSFER_DESCRIPTOR,
  validateStudioZipBytes,
} from './native-zip-transfer.ts'
import { isWriteAllowedEnvironment, type StudioImportStageResult } from './studio-write-client.ts'

type Notice = { tone: ui.Tone; headline: string; guidance?: string }
const group = css({
  display: 'grid',
  gap: '12px',
  justifyItems: 'start',
  overflowWrap: 'anywhere',
  '@media (forced-colors: active)': {
    '& label svg': { fill: 'currentColor' },
    '& [role="switch"] span': { outline: '1px solid currentColor' },
  },
})
function download(bytes: Uint8Array, filename: string) {
  const link = document.createElement('a')
  link.download = filename
  link.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }))
  try {
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
}

function createTransfer(handle: Handle<Props>, onUnknown?: () => void) {
  const ticket = handle.props.captureTicket()
  const current = () => !handle.signal.aborted && handle.props.isDocumentTicketCurrent(ticket)
  const render = () => ui.requestRender(handle)
  const state: { busy: boolean; notice: Notice | undefined } = { busy: false, notice: undefined }
  async function run(action: string, task: () => Promise<Notice | undefined>) {
    if (state.busy || !current()) {
      return
    }
    state.busy = true
    state.notice = { tone: 'info', headline: 'Working with Studio…' }
    render()
    try {
      state.notice = await task()
    } catch (error) {
      if (isOutcomeUnknownError(error)) {
        onUnknown?.()
        state.notice = {
          tone: 'warning',
          headline: `${action} unconfirmed`,
          guidance: 'Check JD Edwards before retrying.',
        }
      } else {
        state.notice = {
          tone: 'danger',
          headline: `${action} failed`,
          guidance: error instanceof Error ? error.message : 'Check your connection to JD Edwards.',
        }
      }
    } finally {
      state.busy = false
      if (current()) {
        render()
      }
    }
  }
  const status = () => state.notice && <ui.Banner {...state.notice} />
  return { current, render, run, state, status }
}

function createExport(handle: Handle<Props>) {
  const { current, render, run, state, status } = createTransfer(handle)
  let byCategory = false
  let category = ''
  let categories: readonly string[] = []
  let includeDependencies = false
  function changeMode(mode: 'current' | 'category') {
    categories = []
    byCategory = mode === 'category'
    category = ''
    state.notice = undefined
    render()
    if (byCategory) {
      void run('Category lookup', async () => {
        const { readClient, doc } = handle.props
        categories = await readClient.getCategories(doc.server.udoType)
        return categories.length ? undefined : { tone: 'info', headline: 'No categories available' }
      })
    }
  }
  function exportZip() {
    void run('Studio ZIP export', async () => {
      const { doc, catalogItems, readClient, writeClient } = handle.props
      const { omwObjectName, udoType } = doc.server
      const omwObjectNames = byCategory
        ? resolveCategoryExportTargets(
            catalogItems ?? (await readClient.listComponentTree(doc.family)),
            category,
          ).omwObjectNames
        : [omwObjectName]
      if (!current()) {
        return
      }
      const bytes = await writeClient.exportUdoZip(omwObjectNames, !includeDependencies, udoType)
      if (!current()) {
        return
      }
      const filename =
        (byCategory ? category : omwObjectName) + STUDIO_ZIP_TRANSFER_DESCRIPTOR.extension
      download(bytes, filename)
      return { tone: 'success', headline: 'Started the Studio ZIP download', guidance: filename }
    })
  }
  return () => {
    const { busy } = state
    return (
      <>
        <ui.SegmentedControl<'current' | 'category'>
          ariaLabel="Objects to export"
          value={byCategory ? 'category' : 'current'}
          options={[
            { value: 'current', label: 'Current object', disabled: busy },
            { value: 'category', label: 'Export by category', disabled: busy },
          ]}
          onChange={changeMode}
        />
        {byCategory ? (
          <ui.SelectField
            label="Category"
            placeholder="Choose a category"
            disabled={busy}
            value={category}
            options={categories.map((value) => ({ value, label: value }))}
            onChange={(value) => {
              category = value
              state.notice = undefined
              render()
            }}
          />
        ) : null}
        <ui.SwitchField
          label="Include dependencies"
          checked={includeDependencies}
          disabled={busy}
          onChange={(value) => {
            includeDependencies = value
            render()
          }}
        />
        <ui.Button disabled={busy || (byCategory && !category)} onPress={exportZip}>
          Export Studio ZIP
        </ui.Button>
        {status()}
      </>
    )
  }
}

function access({ writeClient, readClient, securityState, security, doc }: Props) {
  return {
    canWriteInEnvironment:
      writeClient.canWriteInEnvironment &&
      isWriteAllowedEnvironment(writeClient.environment) &&
      readClient.environment === writeClient.environment,
    securityState: securityState ?? 'failed',
    security: security?.udoType === doc.server.udoType ? security : undefined,
  } as const
}

function canUpload(props: Props) {
  const { canWriteInEnvironment, securityState, security } = access(props)
  return (
    canWriteInEnvironment === true &&
    securityState === 'ready' &&
    security?.objectTypeEnabled === true &&
    security.createAuthority === true
  )
}

export function NativeZipTransferPanel(handle: Handle<Props>) {
  const exportControls = createExport(handle)
  const { current, render, run, state, status } = createTransfer(handle, resetSelection)
  let staged: (StudioImportStageResult & { writer: Props['writeClient'] }) | undefined
  let selectedFiles: readonly string[] = []
  let confirmedImport = false
  function guard() {
    return evaluateNativeZipImportGuard({
      ...access(handle.props),
      stagedFiles: staged?.fileList ?? [],
      selectedFiles,
      confirmedImport,
    })
  }
  function resetSelection() {
    staged = undefined
    selectedFiles = []
    confirmedImport = false
  }
  function scope(phase: string) {
    const { endpoint, environment, username } = handle.props.readClient
    return JSON.stringify([phase, endpoint, environment, username])
  }
  function upload(file: File) {
    if (!canUpload(handle.props)) {
      return
    }
    void run('Studio ZIP upload', async () => {
      resetSelection()
      const { writeClient } = handle.props
      const bytes = new Uint8Array(await file.arrayBuffer())
      const fileName = file.name
      validateStudioZipBytes(bytes, fileName)
      const admit = () =>
        current() && handle.props.writeClient === writeClient && canUpload(handle.props)
      if (!admit()) {
        return
      }
      const uniqueId = crypto.randomUUID()
      const intent = compileStudioImportStageIntent({ fileName, uniqueId, bytes })
      const outcome = await runStudioDurableIntent({
        intent,
        scopeKey: scope(intent.kind),
        admit,
        transports: { studioImport: writeClient, mediaUploadBytes: bytes },
      })
      assert(outcome.kind === 'studioImportStage', 'Expected an upload receipt.')
      if (!admit()) {
        return
      }
      staged = { ...outcome.receipt, writer: writeClient }
      return { tone: 'info', headline: 'Uploaded archive', guidance: fileName }
    })
  }
  function chooseZip() {
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = STUDIO_ZIP_TRANSFER_DESCRIPTOR.extension
    picker.onchange = () => {
      const file = picker.files?.[0]
      if (file) {
        upload(file)
      }
    }
    picker.click()
  }
  function commit() {
    if (!staged || !guard().allowed) {
      return
    }
    const { uniqueId } = staged
    const { writeClient, readClient } = handle.props
    void run('Studio ZIP import', async () => {
      const intent = compileStudioImportCommitIntent({ uniqueId, selectedFiles })
      const outcome = await runStudioDurableIntent({
        intent,
        scopeKey: scope(intent.kind),
        admit: () => current() && handle.props.writeClient === writeClient && guard().allowed,
        transports: { studioImport: writeClient },
      })
      assert(outcome.kind === 'studioImportCommit', 'Expected an import receipt.')
      resetSelection()
      const offline = readClient.mode === 'offline'
      const headline = offline ? 'Simulated import in the offline sandbox' : 'Imported files'
      return { tone: 'success', headline, guidance: outcome.result.join(', ') }
    })
  }
  return () => {
    if (staged && staged.writer !== handle.props.writeClient) {
      resetSelection()
      state.notice = undefined
    }
    const { busy } = state
    const decision = guard()
    return (
      <div mix={group}>
        <div>{STUDIO_ZIP_TRANSFER_DESCRIPTOR.description}</div>
        {exportControls()}
        <ui.Button
          variant="secondary"
          disabled={busy || !canUpload(handle.props)}
          onPress={chooseZip}
        >
          Upload Studio ZIP
        </ui.Button>
        {staged?.fileList.map((file, index) => (
          <ui.Checkbox
            key={index}
            label={file}
            checked={selectedFiles.includes(file)}
            disabled={busy}
            onChange={(checked) => {
              selectedFiles = checked
                ? [...selectedFiles, file]
                : selectedFiles.filter((f) => f !== file)
              confirmedImport = false
              render()
            }}
          />
        ))}
        {staged ? (
          <ui.Checkbox
            label={`Import these files into ${handle.props.writeClient.environment}`}
            checked={confirmedImport}
            disabled={busy || !selectedFiles.length || !canUpload(handle.props)}
            onChange={(checked) => {
              confirmedImport = checked
              render()
            }}
          />
        ) : null}
        <ui.Button disabled={busy || !decision.allowed} onPress={commit}>
          Import selected files
        </ui.Button>
        {!decision.allowed ? <div>{decision.reason}</div> : null}
        {status()}
      </div>
    )
  }
}
