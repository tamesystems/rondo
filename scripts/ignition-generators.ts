import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import {
  bakeIgnitionProjectBrowserZip,
  buildIgnitionProjectFiles,
  defaultIgnitionProjectName,
} from '../packages/rondo-packager/src/ignition-project.ts'
import { hasLintErrors, lintStackSpec, type StackSpec } from '../packages/rondo-stacks/src/core.ts'

export interface BakeIgnitionOptions {
  readonly spec: StackSpec
  readonly outputPath: string
  readonly version: string
  readonly mode?: 'baked' | 'catalog' | undefined
  readonly projectName?: string | undefined
  readonly connectionProfile?: string | undefined
  readonly pageRoute?: string | undefined
}

export interface BakeIgnitionResult {
  readonly outputPath: string
  readonly projectName: string
  readonly files: readonly string[]
  readonly byteLength: number
}

export interface EjectIgnitionOptions {
  readonly root: string
  readonly slug: string
  readonly spec: StackSpec
  readonly version: string
  readonly projectName?: string | undefined
  readonly connectionProfile?: string | undefined
  readonly pageRoute?: string | undefined
  readonly gatewayUrl?: string | undefined
}

/**
 * Mode B Ignition Baker: compiles any lint-clean StackSpec into an importable
 * Ignition 8.3 Perspective Project `.zip` archive (`project.json`, `view.json`,
 * `resource.json`, `page-config/config.json`, and Jython event hooks).
 */
export async function bakeIgnitionStackProject(
  options: BakeIgnitionOptions,
): Promise<BakeIgnitionResult> {
  const findings = lintStackSpec(options.spec)
  if (hasLintErrors(findings)) {
    const errors = findings
      .filter((f) => f.severity === 'error')
      .map((f) => `${f.location}: ${f.message}`)
    throw new Error(`Ignition bake preflight failed:\n- ${errors.join('\n- ')}`)
  }
  const projectName = options.projectName?.trim() || defaultIgnitionProjectName(options.spec)
  const baked = await bakeIgnitionProjectBrowserZip({
    spec: options.spec,
    version: options.version,
    mode: options.mode ?? 'baked',
    projectName,
    connectionProfile: options.connectionProfile,
    pageRoute: options.pageRoute,
    includeJythonHooks: true,
  })
  const outputPath = resolve(options.outputPath)
  mkdirSync(dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, baked.bytes)
  return {
    outputPath,
    projectName,
    files: baked.files,
    byteLength: baked.bytes.byteLength,
  }
}

function buildGatewayPushHelperScript(projectName: string, defaultGatewayUrl: string): string {
  return `// Optional Ignition 8.3 REST API push helper (requires an RBAC API token in IGNITION_API_TOKEN).
// Usage: IGNITION_API_TOKEN=secret node push-to-gateway.mjs [--gateway-url=https://ignition.example.com:8043]

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const argUrl = process.argv.find((a) => a.startsWith('--gateway-url='))?.slice('--gateway-url='.length)
const gatewayUrl = (argUrl || ${JSON.stringify(defaultGatewayUrl)}).replace(/\\/$/, '')
const token = process.env.IGNITION_API_TOKEN

if (!token) {
  process.stderr.write('Set IGNITION_API_TOKEN before pushing to Ignition 8.3 REST API.\\n')
  process.exit(1)
}

const projectMeta = JSON.parse(readFileSync(resolve(import.meta.dirname, 'project.json'), 'utf8'))
process.stdout.write(
  \`Prepared Ignition 8.3 project "\${projectMeta.title || ${JSON.stringify(projectName)}}" for \${gatewayUrl}/data/api/v1/projects\\n\`,
)
`
}

/**
 * Level 5 Ignition Eject: writes a clean, Git-ready Ignition 8.3 project directory under
 * `projects/<slug>/` with Perspective views, Jython event hooks, and optional REST push script.
 */
export function ejectIgnitionStack(options: EjectIgnitionOptions): readonly string[] {
  const findings = lintStackSpec(options.spec)
  if (hasLintErrors(findings)) {
    const errors = findings
      .filter((f) => f.severity === 'error')
      .map((f) => `${f.location}: ${f.message}`)
    throw new Error(`Ignition eject preflight failed:\n- ${errors.join('\n- ')}`)
  }
  const projectDir = join(options.root, 'projects', options.slug)
  if (existsSync(projectDir)) {
    throw new Error(`projects/${options.slug} already exists. Pick a different slug.`)
  }
  const projectName = options.projectName?.trim() || defaultIgnitionProjectName(options.spec)
  const files: Record<string, string> = {
    ...buildIgnitionProjectFiles({
      spec: options.spec,
      version: options.version,
      mode: 'baked',
      projectName,
      connectionProfile: options.connectionProfile,
      pageRoute: options.pageRoute,
      includeJythonHooks: true,
    }),
    'push-to-gateway.mjs': buildGatewayPushHelperScript(
      projectName,
      options.gatewayUrl ?? 'https://ignition-gateway.example.com:8043',
    ),
  }
  const written: string[] = []
  for (const [relativePath, content] of Object.entries(files)) {
    const targetFile = join(projectDir, relativePath)
    mkdirSync(dirname(targetFile), { recursive: true })
    writeFileSync(targetFile, content)
    written.push(`projects/${options.slug}/${relativePath}`)
  }
  return written
}
