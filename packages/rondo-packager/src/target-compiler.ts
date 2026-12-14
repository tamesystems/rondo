import { assertNever } from '@tamesystems/rondo-host'

import {
  buildAndroidProjectFiles,
  defaultAndroidPackageForStack,
  type AndroidProjectOptions,
  type AndroidProjectSpecLike,
} from './android-project.ts'
import { createBrowserZip, type BrowserZipEntry } from './browser-zip.ts'
import { findPackageProblems } from './classic-page.ts'
import {
  buildIgnitionProjectFiles,
  defaultIgnitionProjectName,
  type IgnitionExportSpecLike,
  type IgnitionProjectOptions,
} from './ignition-project.ts'

// Pure, isomorphic (zero `node:fs`) multi-target compiler unifying Studio browser export,
// `stack:bake`, and `stack:eject` across Classic Pages (`e1`), Android/iOS handhelds, and
// Ignition 8.3 Perspective projects.

export type CompileTargetKind = 'e1' | 'android' | 'ios' | 'ignition'

export interface CompiledTargetFile {
  readonly path: string
  readonly content: string | Uint8Array
}

export interface CompiledTargetBundle {
  readonly target: CompileTargetKind
  readonly filename: string
  readonly files: readonly CompiledTargetFile[]
  readonly warnings: readonly string[]
}

export interface CompiledTargetZip extends CompiledTargetBundle {
  readonly bytes: Uint8Array
}

export type CompileTargetSpecLike = AndroidProjectSpecLike & IgnitionExportSpecLike

export interface CompileTargetOptions {
  readonly version: string
  /** Required when compiling `'e1'` Classic Pages: pre-built runtime assets (including `home.html`). */
  readonly classicPageFiles?: readonly CompiledTargetFile[] | undefined
  readonly android?: Partial<Omit<AndroidProjectOptions, 'spec' | 'version'>> | undefined
  readonly ignition?: Omit<IgnitionProjectOptions, 'spec' | 'version'> | undefined
}

function safeSlug(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
  return clean !== '' ? clean : 'e1-stack'
}

function safeVersion(raw: string): string {
  return raw.trim().replaceAll(/[^a-zA-Z0-9._-]+/g, '_') || '0_0_0'
}

function recordToCompiledFiles(
  record: Readonly<Record<string, string>>,
): readonly CompiledTargetFile[] {
  return Object.entries(record)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, content]) => ({ path, content }))
}

function compileClassicPageTarget(
  spec: CompileTargetSpecLike,
  options: CompileTargetOptions,
): CompiledTargetBundle {
  const baseFiles = options.classicPageFiles ?? []
  const paths = baseFiles.map((f) => f.path)
  const problems = findPackageProblems(paths)
  if (problems.length > 0) {
    throw new Error(`Classic Page package validation failed: ${problems.join('; ')}`)
  }
  return {
    target: 'e1',
    filename: `${safeSlug(spec.meta.id)}-classic-page-${safeVersion(options.version)}.zip`,
    files: baseFiles,
    warnings: [],
  }
}

function compileAndroidTarget(
  spec: CompileTargetSpecLike,
  target: 'android' | 'ios',
  options: CompileTargetOptions,
  slug: string,
  ver: string,
): CompiledTargetBundle {
  const files = buildAndroidProjectFiles({
    spec,
    version: options.version,
    androidPackage: options.android?.androidPackage ?? defaultAndroidPackageForStack(spec),
    normalizedAisUrl: options.android?.normalizedAisUrl ?? '',
    scannerPreset: options.android?.scannerPreset ?? 'zebra-datawedge',
  })
  return {
    target,
    filename: `${slug}-${target}-project-${ver}.zip`,
    files: recordToCompiledFiles(files),
    warnings: [],
  }
}

function compileIgnitionTarget(
  spec: CompileTargetSpecLike,
  options: CompileTargetOptions,
  ver: string,
): CompiledTargetBundle {
  const projectName = options.ignition?.projectName?.trim() || defaultIgnitionProjectName(spec)
  const files = buildIgnitionProjectFiles({
    ...options.ignition,
    spec,
    version: options.version,
    projectName,
  })
  return {
    target: 'ignition',
    filename: `${projectName}-${ver}.zip`,
    files: recordToCompiledFiles(files),
    warnings: [],
  }
}

/**
 * Pure isomorphic target compiler (`compileTarget(spec, target, opts)`).
 * Produces deterministic, validated file maps for `'e1'`, `'android'`, `'ios'`, or `'ignition'`
 * without touching `node:fs`, allowing identical compilation in browsers and Node CLIs.
 */
export function compileTarget(
  spec: CompileTargetSpecLike,
  target: CompileTargetKind,
  options: CompileTargetOptions,
): CompiledTargetBundle {
  const slug = safeSlug(spec.meta.id)
  const ver = safeVersion(options.version)
  switch (target) {
    case 'e1':
      return compileClassicPageTarget(spec, options)
    case 'android':
    case 'ios':
      return compileAndroidTarget(spec, target, options, slug, ver)
    case 'ignition':
      return compileIgnitionTarget(spec, options, ver)
    default:
      assertNever(target)
  }
}

/** Compiles a target bundle and packages its files into a browser/Node-compatible ZIP archive. */
export async function compileTargetZip(
  spec: CompileTargetSpecLike,
  target: CompileTargetKind,
  options: CompileTargetOptions,
): Promise<CompiledTargetZip> {
  const bundle = compileTarget(spec, target, options)
  const encoder = new TextEncoder()
  const entries: BrowserZipEntry[] = bundle.files.map((file) => ({
    path: file.path,
    data: typeof file.content === 'string' ? encoder.encode(file.content) : file.content,
  }))
  const bytes = await createBrowserZip(entries)
  return { ...bundle, bytes }
}
