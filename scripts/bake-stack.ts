import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

import {
  buildApVoucherExceptionsStack,
  buildCamEquipmentInspectionStack,
  buildCustomerOnboardingStack,
  buildCycleCountApprovalStack,
  buildRfidShipConfirmStack,
} from '../apps/studio/app/stacks/lighthouse-templates.ts'
import {
  buildCheckweigherSpcMonitorStack,
  buildLotQaDispositionStack,
  buildSupplyChainCafeOneStack,
} from '../apps/studio/app/stacks/lighthouse-wave3-templates.ts'
import { readBuildVersion, versionIn } from '../packages/rondo-packager/src/build-version.ts'
import {
  bakeStackClassicPageZip,
  type BrowserZipEntry,
} from '../packages/rondo-packager/src/browser-zip.ts'
import {
  ADDRESS_BOOK_STACK,
  HELD_ORDERS_STACK,
  parseStackSpec,
  preflightStackSpecForPublishAsync,
  type StackSpec,
} from '../packages/rondo-stacks/src/core.ts'

import {
  bakeAndroidStackProject,
  HANDHELD_TRANSFER_SAMPLE,
  parseScannerPreset,
  type AndroidScannerPreset,
  type BuildTarget,
} from './android-generators.ts'
import { bakeIgnitionStackProject } from './ignition-generators.ts'

// CLI baker: turns any validated StackSpec JSON (or built-in sample) into either:
//   - an Oracle EnterpriseOne Classic Page `.zip` (`--target=e1`, default), or
//   - a standalone Mode B Expo/Gradle Android project (`--target=android`).
// Usage:
//   pnpm stack:bake <held-orders|address-book|handheld-transfer|path/to/stack.json>
//                   [--target=e1|android] [--out=path] [--package=org.example.app]
//                   [--ais-url=https://ais.example.com] [--scanner=keyboard-wedge]

const BUILTIN_SAMPLES: Readonly<Record<string, StackSpec>> = {
  'held-orders': HELD_ORDERS_STACK,
  'address-book': ADDRESS_BOOK_STACK,
  'handheld-transfer': HANDHELD_TRANSFER_SAMPLE,
  'ba-customer-onboarding': buildCustomerOnboardingStack(new Set()),
  'ba-cam-equipment-inspection': buildCamEquipmentInspectionStack(new Set()),
  'ba-ap-voucher-exceptions': buildApVoucherExceptionsStack(new Set()),
  'ba-cycle-count-approval': buildCycleCountApprovalStack(new Set()),
  'ba-rfid-ship-confirm': buildRfidShipConfirmStack(new Set()),
  'ba-lot-qa-disposition': buildLotQaDispositionStack(new Set()),
  'ba-checkweigher-spc-monitor': buildCheckweigherSpcMonitorStack(new Set()),
  'ba-supply-chain-cafeone-triage': buildSupplyChainCafeOneStack(new Set()),
}

export interface ParsedBakeArgs {
  readonly source: string
  readonly target: BuildTarget
  readonly out?: string | undefined
  readonly androidPackage?: string | undefined
  readonly aisUrl?: string | undefined
  readonly scannerPreset: AndroidScannerPreset
  readonly ignitionProject?: string | undefined
  readonly ignitionProfile?: string | undefined
  readonly ignitionRoute?: string | undefined
  readonly ignitionMode?: 'baked' | 'catalog' | undefined
  readonly ignitionGatewayUrl?: string | undefined
  readonly nativePerspectiveOnly?: boolean | undefined
}

function readFlagValue(args: readonly string[], prefix: string): string | undefined {
  const hit = args.find((arg) => arg.startsWith(prefix))
  return hit !== undefined ? hit.slice(prefix.length) : undefined
}

const VALID_TARGETS = new Set<BuildTarget>(['e1', 'android', 'ios', 'ignition'])

function parseIgnitionBakeMode(raw: string | undefined): 'baked' | 'catalog' | undefined {
  if (raw === 'catalog' || raw === 'baked') {
    return raw
  }
  return undefined
}

function readOptionalBakeFlags(
  args: readonly string[],
): Omit<ParsedBakeArgs, 'source' | 'target' | 'scannerPreset'> {
  const pairs: readonly [
    keyof Omit<ParsedBakeArgs, 'source' | 'target' | 'scannerPreset'>,
    string | undefined,
  ][] = [
    ['out', readFlagValue(args, '--out=')],
    ['androidPackage', readFlagValue(args, '--package=')],
    ['aisUrl', readFlagValue(args, '--ais-url=')],
    ['ignitionProject', readFlagValue(args, '--project=')],
    ['ignitionProfile', readFlagValue(args, '--profile=')],
    ['ignitionRoute', readFlagValue(args, '--route=')],
    ['ignitionMode', parseIgnitionBakeMode(readFlagValue(args, '--mode='))],
    ['ignitionGatewayUrl', readFlagValue(args, '--gateway-url=')],
  ]
  const out: Record<string, string | boolean> = {}
  for (const [k, v] of pairs) {
    if (v !== undefined) {
      out[k] = v
    }
  }
  if (args.includes('--native-perspective-only')) {
    out.nativePerspectiveOnly = true
  }
  return out
}

export function parseBakeArgs(args: readonly string[]): ParsedBakeArgs | string {
  const source = args.find((arg) => !arg.startsWith('--'))
  if (source === undefined) {
    return 'Usage: pnpm stack:bake <held-orders|address-book|handheld-transfer|path/to/stack.json> [--target=e1|android|ios|ignition] [--out=path] [--package=org.example.app] [--ais-url=https://...] [--scanner=keyboard-wedge] [--project=Name] [--profile=default]'
  }
  const rawTarget = (readFlagValue(args, '--target=') ?? 'e1') as BuildTarget
  if (!VALID_TARGETS.has(rawTarget)) {
    return `Unsupported --target="${rawTarget}". Use --target=e1, --target=android, --target=ios, or --target=ignition.`
  }
  const scanner = parseScannerPreset(readFlagValue(args, '--scanner='))
  if (!scanner.ok) {
    return scanner.error
  }
  return {
    source,
    target: rawTarget,
    scannerPreset: scanner.value,
    ...readOptionalBakeFlags(args),
  }
}

function loadSpec(source: string): StackSpec {
  const builtin = BUILTIN_SAMPLES[source]
  if (builtin !== undefined) {
    return builtin
  }
  const raw: unknown = JSON.parse(readFileSync(resolve(source), 'utf8'))
  const parsed = parseStackSpec(raw)
  if (!parsed.ok) {
    throw new Error(`Invalid StackSpec: ${parsed.errors.join(' ')}`)
  }
  return parsed.spec
}

function collectRuntimeAssets(
  distDir: string,
  includeScriptsChunk: boolean,
): {
  entryScriptPath: string
  extraAssets: BrowserZipEntry[]
} {
  if (!existsSync(distDir)) {
    throw new Error('apps/studio/dist is missing. Run `pnpm run stacks:build` first.')
  }
  const extraAssets: BrowserZipEntry[] = []
  let entryScriptPath: string | undefined
  for (const entry of readdirSync(distDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) {
      continue
    }
    const fullPath = join(entry.parentPath, entry.name)
    const relPath = relative(distDir, fullPath).replaceAll('\\', '/')
    if (relPath === 'home.html' || relPath === 'stack.js') {
      continue
    }
    if (!includeScriptsChunk && /^assets\/script-runner-[^/]+\.js$/.test(relPath)) {
      continue
    }
    if (/^assets\/index-[^/]+\.js$/.test(relPath)) {
      entryScriptPath = relPath
    }
    extraAssets.push({ path: relPath, data: new Uint8Array(readFileSync(fullPath)) })
  }
  if (entryScriptPath === undefined) {
    throw new Error('Could not find apps/studio/dist/assets/index-*.js entry bundle.')
  }
  return { entryScriptPath, extraAssets }
}

function ensureFreshStudioDist(distDir: string, root: string, version: string): void {
  const homeHtmlPath = join(distDir, 'home.html')
  const builtVersion = existsSync(homeHtmlPath)
    ? versionIn(readFileSync(homeHtmlPath, 'utf8'), 'studio')
    : undefined
  if (builtVersion === version) {
    return
  }
  process.stdout.write(
    `Rebuilding apps/studio/dist (${builtVersion ?? 'missing'} -> ${version}) so the baked Classic Page version matches...\n`,
  )
  const built = spawnSync('pnpm', ['run', 'studio:build'], {
    cwd: root,
    shell: process.platform === 'win32',
    stdio: 'inherit',
  })
  if (built.status !== 0) {
    throw new Error('Failed rebuilding apps/studio/dist before Classic Page bake.')
  }
}

async function bakeClassicPage(spec: StackSpec, root: string, version: string, out?: string) {
  const distDir = join(root, 'apps/studio/dist')
  ensureFreshStudioDist(distDir, root, version)
  const hasScripts = Object.keys(spec.scripts ?? {}).length > 0
  const { entryScriptPath, extraAssets } = collectRuntimeAssets(distDir, hasScripts)
  const baked = await bakeStackClassicPageZip({
    spec,
    title: spec.meta.title,
    version,
    entryScriptPath,
    extraAssets,
  })
  const outputPath = resolve(out ?? join('release', `${spec.meta.id}-classic-page-${version}.zip`))
  mkdirSync(dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, baked.bytes)
  process.stdout.write(
    `Baked ${spec.meta.title} (${baked.files.length} files, ${(baked.bytes.byteLength / 1024).toFixed(1)} kB) -> ${outputPath}\n`,
  )
}

async function main(): Promise<void> {
  const parsed = parseBakeArgs(process.argv.slice(2))
  if (typeof parsed === 'string') {
    process.stderr.write(`${parsed}\n`)
    process.exit(1)
  }
  const spec = loadSpec(parsed.source)
  const preflight = await preflightStackSpecForPublishAsync(spec)
  if (!preflight.ok) {
    const errors =
      preflight.parseErrors.length > 0
        ? preflight.parseErrors
        : preflight.findings
            .filter((finding) => finding.severity === 'error')
            .map((finding) => `${finding.location}: ${finding.message}`)
    throw new Error(`Stack preflight failed:\n- ${errors.join('\n- ')}`)
  }
  const root = resolve('.')
  const version = readBuildVersion(root)
  if (parsed.target === 'android' || parsed.target === 'ios') {
    const outputDir = resolve(
      parsed.out ?? join('release', `${spec.meta.id}-${parsed.target}-${version}`),
    )
    const result = bakeAndroidStackProject({
      spec,
      outputDir,
      version,
      androidPackage: parsed.androidPackage,
      defaultAisUrl: parsed.aisUrl,
      scannerPreset: parsed.scannerPreset,
    })
    const label = parsed.target === 'ios' ? 'iOS / Expo' : 'Android'
    process.stdout.write(
      `Baked ${label} project "${spec.meta.title}" (${result.androidPackage}, ${result.files.length} files) -> ${result.outputDir}\n`,
    )
    return
  }
  if (parsed.target === 'ignition') {
    const outputPath = resolve(
      parsed.out ?? join('release', `${spec.meta.id}-ignition-${version}.zip`),
    )
    const result = await bakeIgnitionStackProject({
      spec,
      outputPath,
      version,
      mode: parsed.ignitionMode,
      projectName: parsed.ignitionProject,
      connectionProfile: parsed.ignitionProfile,
      pageRoute: parsed.ignitionRoute,
      nativePerspectiveOnly: parsed.nativePerspectiveOnly,
      gatewayUrl: parsed.ignitionGatewayUrl,
    })
    const pushNote = result.pushedGatewayUrl ? ` & pushed to ${result.pushedGatewayUrl}` : ''
    process.stdout.write(
      `Baked Ignition 8.3 project "${result.projectName}" (${result.files.length} files, ${(result.byteLength / 1024).toFixed(1)} kB) -> ${result.outputPath}${pushNote}\n`,
    )
    return
  }
  await bakeClassicPage(spec, root, version, parsed.out)
}

if (import.meta.main) {
  await main()
}
