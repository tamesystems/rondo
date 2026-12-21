import { expect, it, vi } from 'vite-plus/test'

import * as studio from './core.ts'

const zip = new Uint8Array([80, 75, 3, 4, 255, 0, 128])
const names = ['SREQ_1', 'SREQ_2']
const item = {
  name: 'Lookup',
  category: 'Orders',
  udoType: 'SREQ',
  omwObjectName: 'SREQ_1',
} as const
const session = {
  endpoint: 'https://studio.example.com',
  environment: 'JDV920',
  username: 'JDE',
  role: '*ALL',
  token: 'test',
}

function writer() {
  const requests: { url: string; method: string | undefined; form: URLSearchParams }[] = []
  const client = studio.createStudioWriteClient({
    session,
    readClient: studio.createOfflineStudioClient(),
    fetch: async (url, init) => {
      requests.push({ url, method: init?.method, form: new URLSearchParams(String(init?.body)) })
      return new Response(zip)
    },
  })
  return { client, requests }
}

it('posts the requested object family and keeps ORCH as the default', async () => {
  const { client, requests } = writer()
  await expect(client.exportUdoZip(names, false, 'SREQ')).resolves.toEqual(zip)
  await client.exportUdoZip(['ORCH_1'], true)
  expect(
    requests.map(({ url, method, form }) => [
      url,
      method,
      form.get('omwObjectName'),
      form.get('type'),
    ]),
  ).toEqual([
    [
      session.endpoint + '/jderest/studio/importexport/export/false',
      'POST',
      'SREQ_1,SREQ_2',
      'SREQ',
    ],
    [session.endpoint + '/jderest/studio/importexport/export/true', 'POST', 'ORCH_1', 'ORCH'],
  ])
})

it('refuses an empty export before sending a request', async () => {
  const { client, requests } = writer()
  for (const selection of [[], [' '], ['SREQ_1', '']]) {
    await expect(client.exportUdoZip(selection, false)).rejects.toThrow(
      'Select objects with valid IDs to export.',
    )
  }
  expect(requests).toEqual([])
})

it('maps Include Dependencies to the inverse Studio primaryOnly flag', () => {
  for (const includeDependencies of [true, false]) {
    expect(
      studio.planNativeZipExport({ omwObjectNames: names, udoType: 'SREQ', includeDependencies }),
    ).toEqual({
      omwObjectNames: names,
      udoType: 'SREQ',
      primaryOnly: !includeDependencies,
    })
  }
})

it('counts distinct IDs in a category even when display names match', () => {
  expect(
    studio.resolveCategoryExportTargets(
      [
        item,
        { ...item, category: 'Invoices', omwObjectName: 'SREQ_3' },
        { ...item, omwObjectName: 'SREQ_2' },
        item,
      ],
      'Orders',
    ),
  ).toEqual({ omwObjectNames: names, udoType: 'SREQ', count: 2 })
  for (const category of [' ', 'Unknown']) {
    expect(() => studio.resolveCategoryExportTargets([item], category)).toThrow(
      'Select a category that contains objects.',
    )
  }
  expect(() =>
    studio.resolveCategoryExportTargets(
      [item, { ...item, udoType: 'ORCH', omwObjectName: 'ORCH_1' }],
      'Orders',
    ),
  ).toThrow('Export one object type at a time.')
})

it('accepts both ZIP signatures and encodes binary content without text conversion', () => {
  studio.validateStudioZipBytes(zip, 'Orders.ZIP')
  studio.validateStudioZipBytes(new Uint8Array([80, 75, 5, 6]), 'empty.zip')
  expect(studio.encodeStudioZipBase64(zip)).toBe('UEsDBP8AgA==')
})

const security = {
  udoType: 'SREQ',
  objectTypeEnabled: true,
  createAuthority: true,
  publishAuthority: false,
  reserveAuthority: false,
}
const access = { canWriteInEnvironment: true, securityState: 'ready', security } as const
const staged = { uniqueId: 'upload', uploadComplete: true, fileList: ['one.xml', 'two.xml'] }
const upload = { ...access, uniqueId: staged.uniqueId, bytes: zip, fileName: 'Orders.zip' }
const selection = { selectedFiles: ['two.xml'], confirmedImport: true }
const guard = { ...access, ...selection, stagedFiles: staged.fileList }

it('refuses an empty file, invalid signature or review bundle before upload', async () => {
  const stage = vi.fn(async () => staged)
  await expect(
    studio.stageAndValidateStudioZip({ ...upload, uniqueId: ' ' }, stage),
  ).rejects.toThrow('Start a new upload to get a valid upload ID.')
  for (const [bytes, fileName, reason] of [
    [new Uint8Array(), 'empty.zip', 'The ZIP file is empty. Choose another file.'],
    [new Uint8Array([80, 75, 3, 6]), 'wrong.zip', 'Choose a valid Studio ZIP archive.'],
    [new Uint8Array([80, 75, 5]), 'short.zip', 'Choose a valid Studio ZIP archive.'],
    [zip, 'review.json', 'Choose a file with the .zip extension.'],
  ] as const) {
    await expect(
      studio.stageAndValidateStudioZip({ ...upload, bytes, fileName }, stage),
    ).rejects.toThrow(reason)
  }
  expect(stage).not.toHaveBeenCalled()
})

it('blocks both import phases when the environment or security check denies access', async () => {
  const stage = vi.fn(async () => staged)
  const commit = vi.fn(async () => selection.selectedFiles)
  for (const [change, reason] of [
    [
      { canWriteInEnvironment: studio.isWriteAllowedEnvironment('JPY920') },
      'This environment is read-only.',
    ],
    [
      { canWriteInEnvironment: studio.isWriteAllowedEnvironment('JPD920') },
      'This environment is read-only.',
    ],
    [{ securityState: 'checking' }, 'Checking your permissions in JD Edwards.'],
    [{ securityState: 'failed' }, 'Could not verify your permissions in JD Edwards.'],
    [{ security: undefined }, 'Could not verify your permissions in JD Edwards.'],
    [
      { security: { ...security, objectTypeEnabled: false } },
      'JD Edwards has disabled this object type for your role.',
    ],
    [
      { security: { ...security, createAuthority: false } },
      'Your role does not allow you to import objects of this type.',
    ],
  ] as const) {
    expect(studio.evaluateNativeZipImportGuard({ ...guard, ...change })).toEqual({
      allowed: false,
      reason,
    })
    await expect(studio.stageAndValidateStudioZip({ ...upload, ...change }, stage)).rejects.toThrow(
      reason,
    )
    await expect(
      studio.commitGuardedStudioZipImport({ ...access, ...selection, staged, ...change }, commit),
    ).rejects.toThrow(reason)
  }
  expect(stage).not.toHaveBeenCalled()
  expect(commit).not.toHaveBeenCalled()
})

it('requires confirmed staged files and an explicit selection before commit', async () => {
  const commit = vi.fn(async () => selection.selectedFiles)
  for (const [change, reason] of [
    [{ stagedFiles: [] }, 'Upload a Studio ZIP archive first.'],
    [{ selectedFiles: [] }, 'Select at least one file to import.'],
    [{ selectedFiles: ['one.xml', 'other.xml'] }, 'Select only files from this upload.'],
    [{ selectedFiles: ['two.xml', 'two.xml'] }, 'Select only files from this upload.'],
    [{ confirmedImport: false }, 'Confirm the import to continue.'],
  ] as const) {
    const input = { ...guard, ...change }
    expect(studio.evaluateNativeZipImportGuard(input)).toEqual({ allowed: false, reason })
    await expect(
      studio.commitGuardedStudioZipImport(
        { ...input, staged: { ...staged, fileList: input.stagedFiles } },
        commit,
      ),
    ).rejects.toThrow(reason)
  }
  expect(commit).not.toHaveBeenCalled()
})

it('refuses incomplete or mismatched uploads and never commits an incomplete stage', async () => {
  const commit = vi.fn(async () => selection.selectedFiles)
  for (const change of [{ uploadComplete: false }, { uniqueId: 'other' }, { fileList: [] }]) {
    await expect(
      studio.stageAndValidateStudioZip(upload, async () => ({ ...staged, ...change })),
    ).rejects.toThrow('Studio did not confirm the upload. Check JD Edwards before retrying.')
  }
  await expect(
    studio.commitGuardedStudioZipImport(
      { ...access, ...selection, staged: { ...staged, uploadComplete: false } },
      commit,
    ),
  ).rejects.toThrow('Upload a Studio ZIP archive first.')
  expect(commit).not.toHaveBeenCalled()
})

it('stages once and sends only confirmed files without retrying an uncertain commit', async () => {
  const stage = vi.fn(async () => staged)
  const uncertain = new Error('Check JD Edwards before retrying.')
  const commit = vi.fn(async () => selection.selectedFiles).mockRejectedValueOnce(uncertain)
  const result = await studio.stageAndValidateStudioZip(upload, stage)
  expect(stage).toHaveBeenCalledExactlyOnceWith('Orders.zip', 'upload', 'UEsDBP8AgA==')
  expect(commit).not.toHaveBeenCalled()
  expect(studio.evaluateNativeZipImportGuard(guard)).toEqual({ allowed: true })
  const input = { ...access, ...selection, staged: result }
  await expect(studio.commitGuardedStudioZipImport(input, commit)).rejects.toBe(uncertain)
  expect(commit).toHaveBeenCalledExactlyOnceWith('upload', ['two.xml'])
  const acknowledged = vi.fn(async () => ['two.xml'])
  await expect(studio.commitGuardedStudioZipImport(input, acknowledged)).resolves.toEqual([
    'two.xml',
  ])
})

it('distinguishes importable Studio archives from JSON review bundles', () => {
  expect(studio.STUDIO_ZIP_TRANSFER_DESCRIPTOR).toEqual({
    kind: 'studio-zip',
    extension: '.zip',
    label: 'Studio ZIP archive',
    description: 'Transfer objects between EnterpriseOne Studio environments using a ZIP archive.',
  })
  expect(studio.GIT_REVIEW_BUNDLE_DESCRIPTOR).toEqual({
    kind: 'git-review-bundle',
    extension: '.json',
    label: 'Git review bundle',
    description: 'Review changes in Git using a JSON file. Studio cannot import this file.',
  })
})

it('posts the ZIP and chosen files to separate Studio import endpoints', async () => {
  const requests: unknown[] = []
  const client = studio.createStudioWriteClient({
    session,
    readClient: studio.createOfflineStudioClient(),
    fetch: async (url, init) => {
      requests.push([url, init?.method, JSON.parse(String(init?.body))])
      return Response.json(requests.length === 1 ? staged : { fileList: selection.selectedFiles })
    },
  })
  const result = await studio.stageAndValidateStudioZip(upload, (...args) =>
    client.stageImportFile(...args),
  )
  const base = session.endpoint + '/jderest/studio/importexport/'
  expect(requests).toEqual([
    [base + 'uploadFile/Orders.zip/upload/ZIP/true/1', 'POST', { metaData: 'UEsDBP8AgA==' }],
  ])
  await expect(
    studio.commitGuardedStudioZipImport({ ...access, ...selection, staged: result }, (...args) =>
      client.commitStagedImport(...args),
    ),
  ).resolves.toEqual(['two.xml'])
  expect(requests).toHaveLength(2)
  expect(requests[1]).toEqual([
    base + 'saveUploadedFile/upload',
    'POST',
    { user: 'JDE', metaData: '{"selectedFiles":["two.xml"]}' },
  ])
})
