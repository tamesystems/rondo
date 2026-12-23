import { bytesToBase64 } from '@tamesystems/rondo-host'

import type { LifecyclePermissionInput } from './lifecycle-permissions.ts'
import type { StudioImportStageResult, StudioWriteClient } from './studio-write-client.ts'
import type { StudioUdoType, UdoCatalogItem } from './udo-catalog.ts'

export const STUDIO_ZIP_TRANSFER_DESCRIPTOR = {
  kind: 'studio-zip',
  extension: '.zip',
  label: 'Studio ZIP archive',
  description: 'Transfer objects between EnterpriseOne Studio environments using a ZIP archive.',
} as const

/** Card titles name the environment each side touches and whether it writes there. */
export const studioZipExportTitle = (environment: string) =>
  `Export from ${environment} (read-only)`
export const studioZipImportTitle = (environment: string) =>
  `Import into ${environment} (writes UDOs)`

export const GIT_REVIEW_BUNDLE_DESCRIPTOR = {
  kind: 'git-review-bundle',
  extension: '.json',
  label: 'Git review bundle',
  description: 'Review changes in Git using a JSON file. Studio cannot import this file.',
} as const

type CategoryItem = Pick<UdoCatalogItem, 'omwObjectName' | 'udoType' | 'category'>

export function resolveCategoryExportTargets(items: readonly CategoryItem[], category: string) {
  const matches = items.filter((item) => item.category === category)
  const first = matches[0]
  if (!category.trim() || !first) {
    throw new Error('Select a category that contains objects.')
  }
  const { udoType } = first
  if (matches.some((item) => item.udoType !== udoType)) {
    throw new Error('Export one object type at a time.')
  }
  const omwObjectNames = [...new Set(matches.map((item) => item.omwObjectName))]
  return { omwObjectNames, udoType, count: omwObjectNames.length }
}

export function planNativeZipExport(input: {
  readonly omwObjectNames: readonly string[]
  readonly udoType: StudioUdoType
  readonly includeDependencies: boolean
}) {
  const { omwObjectNames, udoType, includeDependencies } = input
  return { omwObjectNames, udoType, primaryOnly: !includeDependencies }
}

export function validateStudioZipBytes(bytes: Uint8Array, fileName: string): void {
  if (!fileName.toLowerCase().endsWith(STUDIO_ZIP_TRANSFER_DESCRIPTOR.extension)) {
    throw new Error('Choose a file with the .zip extension.')
  }
  if (!bytes.length) {
    throw new Error('The ZIP file is empty. Choose another file.')
  }
  const signature = String.fromCharCode(...bytes.subarray(0, 4))
  if (signature !== 'PK\x03\x04' && signature !== 'PK\x05\x06') {
    throw new Error('Choose a valid Studio ZIP archive.')
  }
}

export function encodeStudioZipBase64(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
}

type ImportAccess = Pick<LifecyclePermissionInput, 'securityState' | 'security'> & {
  readonly canWriteInEnvironment: boolean
}

type ImportSelection = ImportAccess & {
  readonly selectedFiles: readonly string[]
  readonly confirmedImport: boolean
}

export type NativeZipImportGuardInput = ImportSelection & {
  readonly stagedFiles: readonly string[]
}

function denied(reason: string) {
  return { allowed: false, reason } as const
}

function checkImportAccess({ canWriteInEnvironment, securityState, security }: ImportAccess) {
  if (canWriteInEnvironment !== true) {
    return denied('This environment is read-only.')
  }
  if (securityState === 'checking') {
    return denied('Checking your permissions in JD Edwards.')
  }
  if (securityState !== 'ready' || !security) {
    return denied('Could not verify your permissions in JD Edwards.')
  }
  if (security.objectTypeEnabled !== true) {
    return denied('JD Edwards has disabled this object type for your role.')
  }
  if (security.createAuthority !== true) {
    return denied('Your role does not allow you to import objects of this type.')
  }
  return { allowed: true } as const
}

export function evaluateNativeZipImportGuard(input: NativeZipImportGuardInput) {
  const access = checkImportAccess(input)
  if (!access.allowed) {
    return access
  }
  const { stagedFiles, selectedFiles, confirmedImport } = input
  if (!stagedFiles.length) {
    return denied('Upload a Studio ZIP archive first.')
  }
  if (!selectedFiles.length) {
    return denied('Select at least one file to import.')
  }
  const available = new Set(stagedFiles)
  if (selectedFiles.some((file) => !file.trim() || !available.delete(file))) {
    return denied('Select only files from this upload.')
  }
  if (confirmedImport !== true) {
    return denied('Confirm the import to continue.')
  }
  return access
}

/** Stage only. The operator reviews the returned list before selecting files to commit. */
export async function stageAndValidateStudioZip(
  input: ImportAccess & {
    readonly bytes: Uint8Array
    readonly fileName: string
    readonly uniqueId: string
  },
  stage: StudioWriteClient['stageImportFile'],
): Promise<StudioImportStageResult> {
  const access = checkImportAccess(input)
  if (!access.allowed) {
    throw new Error(access.reason)
  }
  const { bytes, fileName, uniqueId } = input
  validateStudioZipBytes(bytes, fileName)
  if (!uniqueId.trim()) {
    throw new Error('Start a new upload to get a valid upload ID.')
  }
  const staged = await stage(fileName, uniqueId, encodeStudioZipBase64(bytes))
  if (staged.uniqueId !== uniqueId || staged.uploadComplete !== true || !staged.fileList.length) {
    throw new Error('Studio did not confirm the upload. Check JD Edwards before retrying.')
  }
  return staged
}

/** Check current permissions and the selection against the same upload used for the commit. */
export async function commitGuardedStudioZipImport(
  input: ImportSelection & { readonly staged: StudioImportStageResult },
  commit: StudioWriteClient['commitStagedImport'],
): Promise<readonly string[]> {
  const { staged, selectedFiles } = input
  const guard = evaluateNativeZipImportGuard({
    ...input,
    stagedFiles: staged.uploadComplete === true && staged.uniqueId.trim() ? staged.fileList : [],
  })
  if (!guard.allowed) {
    throw new Error(guard.reason)
  }
  return commit(staged.uniqueId, selectedFiles)
}
