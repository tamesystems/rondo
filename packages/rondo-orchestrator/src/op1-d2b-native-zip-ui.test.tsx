// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'

import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  createStudioWriteClient,
  LifecycleModal,
  OrchestratorStudio,
  type LifecycleModalProps,
  type StudioReadClient,
  type StudioWriteClient,
} from './index.ts'
import { openWorkbenchDoc } from './workbench-doc.ts'
import { installTestWebLocks } from './test/web-locks.ts'

CSSStyleSheet.prototype.insertRule = () => 0
const bytes = new Uint8Array([80, 75, 3, 4])
const id = 'ORCH_260101001'
const upload = 'Upload Studio ZIP'
const commit = 'Import selected files'
let root: ReturnType<typeof createRoot>
let container: HTMLElement
let restoreLocks: (() => void) | undefined
beforeEach(() => {
  restoreLocks = installTestWebLocks()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  restoreLocks?.()
  restoreLocks = undefined
  root.dispose()
  container.remove()
  vi.restoreAllMocks()
  localStorage.clear()
})
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 25))
  root.flush()
}
function button(label: string) {
  const found = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === label,
  )
  expect(found, label).toBeDefined()
  return found!
}
async function press(label: string) {
  button(label).click()
  await settle()
}
async function studio(
  read = createOfflineStudioClient(),
  write = createOfflineStudioWriteClient(),
) {
  root.render(<OrchestratorStudio studioClient={read} studioWriteClient={write} />)
  root.flush()
  await settle()
}
async function openZip() {
  await press('Lifecycle and publishing')
  await press('Studio ZIP')
}

it('distinguishes Git review JSON from Studio ZIP and reports unavailable sandbox export', async () => {
  await studio()
  await press('More')
  expect(button('Export Git review bundle').title).toBe(
    'Review changes in Git using a JSON file. Studio cannot import this file.',
  )
  expect(button('Lifecycle and publishing').title).toContain('Studio ZIP archive')
  await openZip()
  expect(container.textContent).toContain(
    'Transfer objects between EnterpriseOne Studio environments using a ZIP archive.',
  )
  await press('Export Studio ZIP')
  expect(container.textContent).toContain(
    'ZIP export is unavailable in the offline sandbox. Connect to JD Edwards to export.',
  )
})

it('downloads the current object and all distinct category IDs with inverse primaryOnly', async () => {
  const base = createOfflineStudioClient()
  const getCategories = vi.fn(async () => ['Orders', 'Empty'])
  const read: StudioReadClient = {
    ...base,
    getCategories,
    async listComponentTree(family) {
      const items = await base.listComponentTree(family)
      const first = { ...items[0]!, category: 'Orders' }
      return [
        first,
        { ...first, omwObjectName: 'ORCH_SECOND' },
        { ...first, omwObjectName: 'OTHER', category: 'Other' },
      ]
    },
  }
  const exportUdoZip = vi.fn(async () => bytes)
  const downloads: string[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download)
  })
  await studio(read, { ...createOfflineStudioWriteClient(), exportUdoZip })
  await openZip()
  expect(button('Current object')).toBeDefined()
  await press('Export Studio ZIP')
  expect(exportUdoZip).toHaveBeenCalledWith([id], true, 'ORCH')
  expect(container.textContent).toContain('Started the Studio ZIP download')
  await press('Export by category')
  expect(getCategories).toHaveBeenCalledWith('ORCH')
  const category = container.querySelector<HTMLSelectElement>('dialog select')!
  category.value = 'Orders'
  category.dispatchEvent(new Event('change', { bubbles: true }))
  await settle()
  container.querySelector<HTMLButtonElement>('dialog [role="switch"]')!.click()
  await settle()
  await press('Export Studio ZIP')
  expect(exportUdoZip).toHaveBeenLastCalledWith([id, 'ORCH_SECOND'], false, 'ORCH')
  expect(downloads).toEqual([id + '.zip', 'Orders.zip'])
  category.value = 'Empty'
  category.dispatchEvent(new Event('change', { bubbles: true }))
  await settle()
  await press('Export Studio ZIP')
  expect(container.textContent).toContain('Select a category that contains objects.')
  expect(exportUdoZip).toHaveBeenCalledTimes(2)
})

async function modal(writer: StudioWriteClient) {
  const readClient = {
    ...createOfflineStudioClient(),
    environment: writer.environment,
    mode: 'live' as const,
  }
  const doc = openWorkbenchDoc({
    family: 'orchestration',
    single: await readClient.getSingleUdo('ORCH', id),
  })
  const security = await readClient.getActionSecurity('ORCH')
  let current = true
  function show(overrides: Partial<LifecycleModalProps> = {}) {
    root.render(
      <LifecycleModal
        canvasAttention={[]}
        doc={doc}
        readClient={readClient}
        writeClient={writer}
        security={security}
        securityState="ready"
        dependencies={[]}
        usages={[]}
        captureTicket={() => ({
          sessionId: 1,
          docLoadId: 1,
          revision: 0,
          family: doc.family,
          omwObjectName: id,
        })}
        isDocumentTicketCurrent={() => current}
        onAppliedWrite={vi.fn()}
        onClose={vi.fn()}
        {...overrides}
      />,
    )
    root.flush()
  }
  show()
  await press('Studio ZIP')
  return {
    show,
    security,
    invalidate: () => {
      current = false
    },
  }
}
function transport(imported = ['B.xml']) {
  const requests: { url: string; metaData: string }[] = []
  const writer = createStudioWriteClient({
    session: {
      environment: 'JDV920',
      username: 'DEV',
      role: '*ALL',
      endpoint: 'https://studio.test',
      token: 'test',
    },
    readClient: createOfflineStudioClient(),
    fetch: async (url, init) => {
      const { metaData } = JSON.parse(String(init?.body)) as { metaData: string }
      requests.push({ url: String(url), metaData })
      return Response.json({
        uploadComplete: true,
        fileList: String(url).includes('/uploadFile/') ? ['A.xml', 'B.xml'] : imported,
      })
    },
  })
  return { writer, requests }
}
async function choose(file = new File([bytes], 'orders.zip')) {
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementationOnce(function (
    this: HTMLInputElement,
  ) {
    expect(this.type).toBe('file')
    expect(this.accept).toBe('.zip')
    Object.defineProperty(this, 'files', { value: [file] })
    this.dispatchEvent(new Event('change'))
  })
  await press(upload)
}
const submit = () =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === commit)
/** Import stays blocked: no submit button before a ZIP is staged, a disabled one after. */
function blocked(reason: string, staged = true) {
  expect(submit()?.disabled).toBe(staged ? true : undefined)
  expect(container.querySelector('dialog')?.textContent).toContain(reason)
}
async function check(label: string) {
  const input = Array.from(container.querySelectorAll('dialog label'))
    .find((el) => el.textContent === label)
    ?.querySelector('input')
  expect(input, label).toBeDefined()
  input!.click()
  await settle()
}
const confirm = 'Import these files into JDV920'

it('blocks upload and commit on read-only environments and unverified or denied authority', async () => {
  const { show, security } = await modal(createOfflineStudioWriteClient('JDV920'))
  for (const environment of ['JPY920', 'JPD920']) {
    show({ writeClient: createOfflineStudioWriteClient(environment) })
    blocked('This environment is read-only.', false)
    expect(button(upload).disabled).toBe(true)
  }
  show({ securityState: 'checking' })
  blocked('Checking your permissions in JD Edwards.', false)
  expect(button(upload).disabled).toBe(true)
  show({ securityState: 'failed' })
  blocked('Could not verify your permissions in JD Edwards.', false)
  expect(button(upload).disabled).toBe(true)
  show({ security: { ...security, createAuthority: false } })
  blocked('Your role does not allow you to import objects of this type.', false)
  expect(button(upload).disabled).toBe(true)
})

it('validates ZIP bytes and commits only the confirmed selection from the same upload', async () => {
  const { writer, requests } = transport()
  const { show, security } = await modal(writer)
  blocked('Upload a Studio ZIP archive first.', false)
  await choose(new File(['invalid'], 'orders.zip'))
  expect(container.textContent).toContain('Choose a valid Studio ZIP archive.')
  expect(requests).toEqual([])
  await choose()
  expect(requests).toHaveLength(1)
  expect(requests[0]!.metaData).toBe('UEsDBA==')
  const match = requests[0]!.url.match(/\/uploadFile\/orders.zip\/([^/]+)\/ZIP\/true\/1$/)
  expect(match).toBeTruthy()
  blocked('Select at least one file to import.')
  await check('B.xml')
  blocked('Confirm the import to continue.')
  await check(confirm)
  expect(button(commit).disabled).toBe(false)
  await check('A.xml')
  blocked('Confirm the import to continue.')
  await check('A.xml')
  await check(confirm)
  show({ security: { ...security, createAuthority: false } })
  blocked('Your role does not allow you to import objects of this type.')
  expect(requests).toHaveLength(1)
  show()
  await press(commit)
  expect(requests[1]!.url).toContain('/saveUploadedFile/' + match![1])
  expect(JSON.parse(requests[1]!.metaData)).toEqual({ selectedFiles: ['B.xml'] })
  expect(container.textContent).toContain('Imported files')
  expect(container.querySelector('dialog')?.textContent).toContain('B.xml')
  expect(container.querySelector('dialog')?.textContent).not.toContain('A.xml')
  expect(submit()).toBeUndefined()
})

it('shows an unconfirmed import and prevents resending after a mismatched receipt', async () => {
  const { writer, requests } = transport(['A.xml'])
  await modal(writer)
  await choose()
  await check('B.xml')
  await check(confirm)
  await press(commit)
  expect(container.textContent).toContain('Studio ZIP import unconfirmed')
  expect(container.textContent).toContain('Check JD Edwards before retrying.')
  expect(submit()).toBeUndefined()
  expect(requests).toHaveLength(2)
  await press('Clear checked import claim')
  expect(container.textContent).toContain('Cleared unconfirmed import claim')
})

it('does not stage bytes read after the document ticket expires', async () => {
  const { writer, requests } = transport()
  const { invalidate } = await modal(writer)
  const file = new File([bytes], 'orders.zip')
  const pending = Promise.withResolvers<ArrayBuffer>()
  vi.spyOn(file, 'arrayBuffer').mockReturnValue(pending.promise)
  await choose(file)
  invalidate()
  pending.resolve(bytes.buffer)
  await settle()
  expect(requests).toEqual([])
})
