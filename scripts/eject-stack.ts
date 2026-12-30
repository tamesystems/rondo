import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { parse as parseYaml } from 'yaml'

import {
  ADDRESS_BOOK_STACK,
  compileBindingWriteIntent,
  compileExecutablePlanAsync,
  compileStackIR,
  generateEd25519SigningKeyPair,
  hasLintErrors,
  HELD_ORDERS_STACK,
  lintStackSpecForPublish,
  parseStackSpec,
  signStackSpecEd25519,
  validateHermeticEjectPackageJson,
  type StackSpec,
} from '../packages/rondo-stacks/src/core.ts'

import {
  ejectAndroidStack,
  HANDHELD_TRANSFER_SAMPLE,
  parseScannerPreset,
  type AndroidScannerPreset,
  type BuildTarget,
} from './android-generators.ts'
import { ejectIgnitionStack } from './ignition-generators.ts'

// Level 5 Graduate / Freeze: ejects any validated StackSpec into either:
//   - a workspace-linked Remix 3 EnterpriseOne Classic Page app under `apps/<slug>/` (`--target=e1`, default), or
//   - an idiomatic standalone Expo/React Native Android handheld app under `apps/<slug>/` (`--target=android`).
// Usage: pnpm stack:eject <held-orders|address-book|handheld-transfer|path/to/stack.json> <slug>
//                         [--target=e1|android] [--package=org.example.app] [--ais-url=https://...] [--scanner=keyboard-wedge]

const SLUG_PATTERN = /^[a-z][a-z0-9-]*$/

const BUILTIN_SAMPLES: Readonly<Record<string, StackSpec>> = {
  'held-orders': HELD_ORDERS_STACK,
  'address-book': ADDRESS_BOOK_STACK,
  'handheld-transfer': HANDHELD_TRANSFER_SAMPLE,
}

export interface EjectStackRequest {
  readonly root: string
  readonly slug: string
  readonly spec: StackSpec
  readonly target?: BuildTarget | undefined
  readonly androidPackage?: string | undefined
  readonly defaultAisUrl?: string | undefined
  readonly scannerPreset?: AndroidScannerPreset | undefined
  readonly ignitionProject?: string | undefined
  readonly ignitionProfile?: string | undefined
  readonly ignitionRoute?: string | undefined
  readonly gatewayUrl?: string | undefined
  /** Emit a self-contained out-of-repo project with pinned semver versions (no workspace or catalog specifiers). */
  readonly standalone?: boolean | undefined
}

export interface ParsedEjectArgs {
  readonly source: string
  readonly slug: string
  readonly target?: BuildTarget | undefined
  readonly androidPackage?: string | undefined
  readonly aisUrl?: string | undefined
  readonly scannerPreset?: AndroidScannerPreset | undefined
  readonly ignitionProject?: string | undefined
  readonly ignitionProfile?: string | undefined
  readonly ignitionRoute?: string | undefined
  readonly gatewayUrl?: string | undefined
  readonly standalone?: boolean | undefined
}

function readEjectFlag(args: readonly string[], prefix: string): string | undefined {
  const hit = args.find((arg) => arg.startsWith(prefix))
  return hit !== undefined ? hit.slice(prefix.length) : undefined
}

const VALID_EJECT_TARGETS = new Set<BuildTarget>(['e1', 'android', 'ios', 'ignition'])

function readOptionalEjectStringFlags(flags: readonly string[]): Record<string, string> {
  const pairs: readonly [string, string | undefined][] = [
    ['androidPackage', readEjectFlag(flags, '--package=')],
    ['aisUrl', readEjectFlag(flags, '--ais-url=')],
    ['ignitionProject', readEjectFlag(flags, '--project=')],
    ['ignitionProfile', readEjectFlag(flags, '--profile=')],
    ['ignitionRoute', readEjectFlag(flags, '--route=')],
    ['gatewayUrl', readEjectFlag(flags, '--gateway-url=')],
  ]
  const out: Record<string, string> = {}
  for (const [k, v] of pairs) {
    if (v !== undefined) {
      out[k] = v
    }
  }
  return out
}

function parseOptionalAndroidFlags(flags: readonly string[]):
  | {
      readonly target?: BuildTarget | undefined
      readonly androidPackage?: string | undefined
      readonly aisUrl?: string | undefined
      readonly scannerPreset?: AndroidScannerPreset | undefined
      readonly ignitionProject?: string | undefined
      readonly ignitionProfile?: string | undefined
      readonly ignitionRoute?: string | undefined
      readonly gatewayUrl?: string | undefined
    }
  | string {
  const rawTarget = readEjectFlag(flags, '--target=')
  if (rawTarget !== undefined && !VALID_EJECT_TARGETS.has(rawTarget as BuildTarget)) {
    return `Unsupported --target="${rawTarget}". Use --target=e1, --target=android, --target=ios, or --target=ignition.`
  }
  const rawScanner = readEjectFlag(flags, '--scanner=')
  const scanner = rawScanner !== undefined ? parseScannerPreset(rawScanner) : undefined
  if (scanner !== undefined && !scanner.ok) {
    return scanner.error
  }
  return {
    ...(rawTarget !== undefined ? { target: rawTarget as BuildTarget } : {}),
    ...(scanner !== undefined ? { scannerPreset: scanner.value } : {}),
    ...(flags.includes('--standalone') ? { standalone: true } : {}),
    ...readOptionalEjectStringFlags(flags),
  }
}

export function parseEjectArgs(args: readonly string[]): ParsedEjectArgs | string {
  const positional = args.filter((arg) => !arg.startsWith('--'))
  const flags = args.filter((arg) => arg.startsWith('--'))
  const [source, slug, extra] = positional
  if (source === undefined || slug === undefined || extra !== undefined) {
    return 'Usage: pnpm stack:eject <held-orders|address-book|handheld-transfer|path/to/stack.json> <slug> [--target=e1|android]'
  }
  if (!SLUG_PATTERN.test(slug)) {
    return `"${slug}" must be lowercase letters, digits, and hyphens (starting with a letter).`
  }
  const parsedFlags = parseOptionalAndroidFlags(flags)
  if (typeof parsedFlags === 'string') {
    return parsedFlags
  }
  return { source, slug, ...parsedFlags }
}

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="6" fill="#312d2a" />
  <rect x="7" y="8" width="18" height="4" rx="1.5" fill="#fbf9f8" />
  <rect x="7" y="14" width="14" height="4" rx="1.5" fill="#f0cc71" />
  <rect x="7" y="20" width="18" height="4" rx="1.5" fill="#227e9e" />
</svg>
`

const VERIFY_COMMAND = 'node app/verify-spec.ts && vp test run --reporter=verbose app'

function verificationFiles(
  slug: string,
  spec: StackSpec,
  standalone: boolean,
): Record<string, string> {
  const { privateKeyHex, publicKeyHex } = generateEd25519SigningKeyPair()
  const { spec: _signedSpec, ...signature } = signStackSpecEd25519(spec, {
    privateKeyHex,
    keyId: 'ejected-spec',
    version: '1',
  })
  return {
    [`app/${slug}/spec-integrity.ts`]: `export const SPEC_SIGNATURE = ${JSON.stringify(signature, null, 2)}
export const SPEC_PUBLIC_KEYS = ${JSON.stringify({ [signature.keyId]: publicKeyHex }, null, 2)}
`,
    'app/verify-spec.ts': `import { hasLintErrors, lintStackSpecForPublish, verifySignedStackEnvelope } from '@tamesystems/rondo-stacks/core'

import { SPEC_PUBLIC_KEYS, SPEC_SIGNATURE } from './${slug}/spec-integrity.ts'
import { STACK_SPEC } from './${slug}/spec.ts'

const findings = lintStackSpecForPublish(STACK_SPEC)
if (hasLintErrors(findings)) {
  throw new Error('Stack publish preflight failed: ' + findings.map(({ location, message }) => location + ': ' + message).join('\\n'))
}
const verified = await verifySignedStackEnvelope({ ...SPEC_SIGNATURE, spec: STACK_SPEC }, {
  requireSignature: true,
  publicKeys: SPEC_PUBLIC_KEYS,
})
if (!verified.ok) {
  throw new Error('Stack signature verification failed: ' + verified.error)
}
`,
    '.github/workflows/rondo-ejected-verify.yml': `name: Verify ejected Rondo stack
on: [push, pull_request]
permissions:
  contents: read
jobs:
  verify:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
      - uses: voidzero-dev/setup-vp@f73b5bad028718b08aaee25279c97aecd73644b3 # v1.23.2
        with:
          node-version: 24.22.1
${
  standalone
    ? '      - run: npm install\n      - run: npm run verify'
    : `      - run: pnpm install --no-frozen-lockfile
      - run: npm run verify
        working-directory: apps/${slug}`
}
`,
  }
}

function stackBehaviorTest(spec: StackSpec): string {
  const calls = compileStackIR(spec).orchestrationCalls
  const mutations = Object.entries(spec.orchestrations).flatMap(([key, binding]) => {
    if (binding.mode !== 'mutation') {
      return []
    }
    const names = new Set([
      ...(binding.declaredInputs ?? []).map(({ name }) => name),
      ...calls
        .filter(({ bindingKey }) => bindingKey === key)
        .flatMap(({ mappedInputs }) => mappedInputs),
    ])
    const inputs = Object.fromEntries([...names].map((name) => [name, '00001']))
    return [{ key, inputs, intent: compileBindingWriteIntent(binding, inputs) }]
  })
  return `// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { expect, it, vi } from 'vite-plus/test'

import { StackRenderer } from '@tamesystems/rondo-stacks'
import { compileBindingWriteIntent } from '@tamesystems/rondo-stacks/core'

import '../test-dom.ts'
import { STACK_SPEC } from './spec.ts'

const cards = ${JSON.stringify(spec.cards.map(({ id }) => id))}
const mutations: readonly { key: string; inputs: Record<string, string>; intent: object }[] = ${JSON.stringify(mutations, null, 2)}

for (const cardId of cards) {
  it('opens card ' + cardId, async () => {
    const onStateChange = vi.fn()
    const enterpriseOne = {
      user: { userId: 'EJECT_TEST' },
      client: { invoke: vi.fn(async () => ({ rowset: [] })) },
    }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const errors: unknown[] = []
    root.addEventListener('error', (event) => errors.push(event.error))
    try {
      expect(STACK_SPEC.cards.some(({ id }) => id === cardId)).toBe(true)
      root.render(<StackRenderer spec={{ ...STACK_SPEC, initialCard: cardId }} enterpriseOne={enterpriseOne} effectMode="read-only" onStateChange={onStateChange} />)
      root.flush()
      await vi.waitFor(() => expect(onStateChange).toHaveBeenCalledWith(expect.objectContaining({ cardId })))
      expect(container.childElementCount).toBeGreaterThan(0)
      expect(errors).toEqual([])
    } finally {
      root.dispose()
      container.remove()
    }
  })
}

for (const { key, inputs, intent } of mutations) {
  it('compiles mutation intent ' + key, () => {
    const binding = STACK_SPEC.orchestrations[key]
    if (binding?.mode !== 'mutation') throw new Error('Missing mutation binding ' + key)
    expect(compileBindingWriteIntent(binding, inputs)).toEqual(intent)
  })
}
`
}

// Happy DOM lacks the CSS layer rule Remix uses. Generated tests only assert DOM behavior.
const TEST_DOM = `const nativeInsertRule = CSSStyleSheet.prototype.insertRule

CSSStyleSheet.prototype.insertRule = function (rule, index = 0) {
  const rules: unknown = this.cssRules
  if (!Array.isArray(rules) || rule.trim() !== '@layer rmx {}') return nativeInsertRule.call(this, rule, index)
  const cssRules: { cssText: string }[] = []
  rules.splice(index, 0, {
    cssText: rule,
    cssRules,
    insertRule(text: string, at = 0) {
      cssRules.splice(at, 0, { cssText: text })
      return at
    },
    deleteRule(at: number) { cssRules.splice(at, 1) },
  })
  return index
}
`

function readmeFile(slug: string, title: string): string {
  return `# ${title}

Ejected JD Edwards EnterpriseOne Classic Page app (\`apps/${slug}/\`, package \`@tamesystems/rondo-${slug}\`).

## Workspace prerequisite

This project is generated to live inside the Rondo pnpm monorepo workspace. Its \`package.json\` uses:

- \`workspace:*\` dependencies (\`@tamesystems/rondo-host\`, \`@tamesystems/rondo-stacks\`, \`@tamesystems/rondo-ui\`, \`@tamesystems/rondo-packager\`) resolved from \`../../packages/*\`, and
- \`catalog:\` dependencies (\`remix\`, \`vite-plus\`) resolved from the monorepo root \`pnpm-workspace.yaml\`.

\`vite.config.ts\` also aliases workspace packages directly from \`../../packages/*\`. These dependencies resolve **only inside this monorepo workspace** and will not install standalone outside the workspace unless those workspace packages are published and every \`workspace:*\` and \`catalog:\` entry is replaced with pinned registry versions.

## Working in this monorepo

Run these commands from the monorepo root (where \`pnpm-workspace.yaml\` lives):

\`\`\`bash
pnpm install
pnpm --filter @tamesystems/rondo-${slug} dev
pnpm --filter @tamesystems/rondo-${slug} build
pnpm --filter @tamesystems/rondo-${slug} verify
node scripts/package-classic-page.ts ${slug}
pnpm check
\`\`\`

Move the generated workflow to the monorepo's root \`.github/workflows/\` directory to enable it in GitHub Actions.

The verify command checks the embedded spec against its export-time Ed25519 signature and runs the stack suite. The project keeps the public verification key. The temporary signing key is discarded.

## Runtime mode

\`app/${slug}/App.tsx\` renders \`<StackRenderer spec={STACK_SPEC} enterpriseOne={e1} effectMode="live" />\` so the Classic Page executes directly against EnterpriseOne (or the local AIS dev proxy during development).
`
}

function configFiles(slug: string, title: string, versionDefine: string): Record<string, string> {
  return {
    'README.md': readmeFile(slug, title),
    'package.json': `${JSON.stringify(
      {
        name: `@tamesystems/rondo-${slug}`,
        version: '0.0.0',
        private: true,
        type: 'module',
        scripts: {
          build: 'vp build',
          dev: 'vp dev',
          preview: 'vp preview',
          verify: VERIFY_COMMAND,
        },
        dependencies: {
          '@tamesystems/rondo-host': 'workspace:*',
          '@tamesystems/rondo-stacks': 'workspace:*',
          '@tamesystems/rondo-ui': 'workspace:*',
          remix: 'catalog:',
        },
        devDependencies: {
          '@tamesystems/rondo-packager': 'workspace:*',
          'happy-dom': 'catalog:',
          'vite-plus': 'catalog:',
        },
      },
      null,
      2,
    )}\n`,
    'vite.config.ts': `import { resolve } from 'node:path'

import { defineConfig } from 'vite-plus'

import { aisProxy, buildVersion, classicPageEntry, versionMeta } from '@tamesystems/rondo-packager/vite'

import { parseConfig } from './app/${slug}/config.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../..')

export default defineConfig(({ mode, command }) => {
  const version = buildVersion(command, REPO_ROOT, ${JSON.stringify(title)})
  return {
    base: './',
    plugins: [versionMeta(${JSON.stringify(slug)}, version), classicPageEntry()],
    define: { ${versionDefine}: JSON.stringify(version) },
    resolve: {
      alias: {
        '@tamesystems/rondo-host/testing': resolve(REPO_ROOT, 'packages/rondo-host/src/testing.ts'),
        '@tamesystems/rondo-host': resolve(REPO_ROOT, 'packages/rondo-host/src/index.ts'),
        '@tamesystems/rondo-stacks/core': resolve(REPO_ROOT, 'packages/rondo-stacks/src/core.ts'),
        '@tamesystems/rondo-stacks/scripts': resolve(
          REPO_ROOT,
          'packages/rondo-stacks/src/script-runner.ts',
        ),
        '@tamesystems/rondo-stacks': resolve(REPO_ROOT, 'packages/rondo-stacks/src/index.ts'),
        '@tamesystems/rondo-ui/format': resolve(REPO_ROOT, 'packages/rondo-ui/src/format.ts'),
        '@tamesystems/rondo-ui/links': resolve(REPO_ROOT, 'packages/rondo-ui/src/links.ts'),
        '@tamesystems/rondo-ui': resolve(REPO_ROOT, 'packages/rondo-ui/src/index.ts'),
      },
    },
    oxc: {
      jsx: { runtime: 'automatic', importSource: 'remix/component' },
    },
    server: {
      proxy: aisProxy(mode, [REPO_ROOT, import.meta.dirname], parseConfig),
    },
    preview: {
      open: '/home.html',
    },
    build: {
      target: 'es2024',
    },
  }
})
`,
    'index.html': `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link rel="icon" type="image/svg+xml" href="./favicon.svg" />
    <title>JDE ${title}</title>
    <script type="module" src="/app/main.tsx"></script>
  </head>
  <body style="margin: 0">
    <p id="${slug}-boot" style="margin: 24px; font-family: system-ui, sans-serif">
      Loading ${title}… If this stays here, clear your browser cache and reload the page.
    </p>
    <div id="${slug}"></div>
  </body>
</html>
`,
    'public/favicon.svg': FAVICON_SVG,
    'app/env.d.ts': `/// <reference types="vite-plus/client" />

interface ImportMetaEnv {
  readonly VITE_AIS_PROXY_PATH?: string | undefined
  readonly VITE_DEV_USER_ID?: string | undefined
}

declare const ${versionDefine}: string

interface ImportMeta {
  readonly env: ImportMetaEnv
}
`,
  }
}

function appFiles(slug: string, spec: StackSpec, versionDefine: string): Record<string, string> {
  const title = spec.meta.title
  return {
    'app/test-dom.ts': TEST_DOM,
    [`app/${slug}/StackBehavior.test.tsx`]: stackBehaviorTest(spec),
    'app/main.tsx': `import { createRoot } from 'remix/component'

import { assert, describeError } from '@tamesystems/rondo-host'
import { configureRenderFailure, showRenderFailure } from '@tamesystems/rondo-ui'

import { PageApp } from './${slug}/App.tsx'

configureRenderFailure({
  id: '${slug}-render-failure',
  label: ${JSON.stringify(title)},
  message: ${JSON.stringify(`${title} hit an error. Reload the page.`)},
})

try {
  const container = document.getElementById('${slug}')
  assert(container !== null, 'the page has an app container')
  const root = createRoot(container)
  let failed = false
  root.addEventListener('error', (event) => {
    failed = true
    console.error(${JSON.stringify(`${title} error:`)}, describeError(event.error))
    showRenderFailure()
  })
  root.render(<PageApp />)
  root.flush()
  if (!failed) {
    document.getElementById('${slug}-boot')?.remove()
  }
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) {
      root.dispose()
    }
  })
} catch (error: unknown) {
  console.error(${JSON.stringify(`${title}: could not start.`)}, describeError(error))
  showRenderFailure()
}
`,
    [`app/${slug}/config.ts`]: `import { parseProxyPath, readSetting, type Environment } from '@tamesystems/rondo-host'

export interface Config {
  readonly aisProxyPath: string | undefined
  readonly devUserId: string | undefined
}

export function parseConfig(environment: Environment): Config {
  return {
    aisProxyPath: parseProxyPath(environment),
    devUserId: readSetting(environment, 'VITE_DEV_USER_ID'),
  }
}
`,
    [`app/${slug}/app-config.ts`]: `import { parseConfig } from './config.ts'

export const buildVersion = ${versionDefine}

export const config = parseConfig({
  VITE_AIS_PROXY_PATH: import.meta.env.DEV ? import.meta.env.VITE_AIS_PROXY_PATH : undefined,
  VITE_DEV_USER_ID: import.meta.env.DEV ? import.meta.env.VITE_DEV_USER_ID : undefined,
})
`,
    [`app/${slug}/spec.ts`]: `import type { StackSpec } from '@tamesystems/rondo-stacks/core'

export const STACK_SPEC: StackSpec = ${JSON.stringify(spec, null, 2)}
`,
    [`app/${slug}/App.tsx`]: `import type { Handle } from 'remix/component'

import {
  connectHost,
  createHttpOrchestrationClient,
  findHost,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { StackRenderer } from '@tamesystems/rondo-stacks'
import { Button, Icon, PageHeader, PageShell, StateScreen } from '@tamesystems/rondo-ui'

import { buildVersion, config } from './app-config.ts'
import { STACK_SPEC } from './spec.ts'

function connect(): EnterpriseOne | undefined {
  const host = findHost()
  if (host !== undefined) {
    return connectHost(host)
  }
  if (import.meta.env.DEV && config.aisProxyPath !== undefined) {
    return {
      client: createHttpOrchestrationClient(config.aisProxyPath),
      user: { userId: config.devUserId ?? 'DEVELOPMENT USERID' },
    }
  }
  return undefined
}

export function PageApp(_handle: Handle) {
  let e1: EnterpriseOne | undefined
  let error: string | undefined
  try {
    e1 = connect()
    if (e1 === undefined) {
      error = ${JSON.stringify(`Open ${title} from JD Edwards EnterpriseOne to continue.`)}
    }
  } catch (caught: unknown) {
    error = caught instanceof Error ? caught.message : String(caught)
  }

  return () => (
    <PageShell
      header={
        <PageHeader
          title={STACK_SPEC.meta.title}
          subtitle={STACK_SPEC.meta.subtitle}
          version={buildVersion}
          user={e1?.user}
        />
      }
    >
      {error || e1 === undefined ? (
        <StateScreen
          icon="alert"
          tone="warning"
          title={${JSON.stringify(`Open ${title} from JD Edwards`)}}
          message={error ?? ${JSON.stringify(`Open ${title} from JD Edwards EnterpriseOne to continue.`)}}
          actions={
            <Button variant="primary" onPress={() => window.location.reload()}>
              <Icon name="rotate" />
              Reload
            </Button>
          }
        />
      ) : (
        <StackRenderer spec={STACK_SPEC} enterpriseOne={e1} effectMode="live" />
      )}
    </PageShell>
  )
}
`,
    [`app/${slug}/App.test.tsx`]: `// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import '../test-dom.ts'
import { PageApp } from './App.tsx'

afterEach(() => {
  document.body.innerHTML = ''
})

describe(${JSON.stringify(title)}, () => {
  it('explains how to open the page when EnterpriseOne is absent', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<PageApp />)
    root.flush()
    expect(container.textContent).toContain(${JSON.stringify(`Open ${title} from JD Edwards EnterpriseOne`)})
    root.dispose()
  })
})
`,
  }
}

function resolveStandaloneVersions(repoRoot: string): {
  readonly remix: string
  readonly vitePlus: string
  readonly happyDom: string
  readonly host: string
  readonly stacks: string
  readonly ui: string
  readonly packager: string
} {
  const workspaceFile = join(repoRoot, 'pnpm-workspace.yaml')
  const catalog = existsSync(workspaceFile) ? readWorkspaceYaml(workspaceFile).catalog : {}
  const readPkgVer = (dir: string): string => {
    const p = join(repoRoot, 'packages', dir, 'package.json')
    if (!existsSync(p)) {
      return '^0.1.0'
    }
    const raw = JSON.parse(readFileSync(p, 'utf8')) as { version?: string }
    return raw.version ? `^${raw.version}` : '^0.1.0'
  }
  return {
    remix: typeof catalog['remix'] === 'string' ? catalog['remix'] : '3.5.0',
    vitePlus: typeof catalog['vite-plus'] === 'string' ? catalog['vite-plus'] : '1.12.0',
    happyDom: typeof catalog['happy-dom'] === 'string' ? catalog['happy-dom'] : '21.0.4',
    host: readPkgVer('rondo-host'),
    stacks: readPkgVer('rondo-stacks'),
    ui: readPkgVer('rondo-ui'),
    packager: readPkgVer('rondo-packager'),
  }
}

function standaloneConfigFiles(
  slug: string,
  title: string,
  versionDefine: string,
  repoRoot: string,
): Record<string, string> {
  const vers = resolveStandaloneVersions(repoRoot)
  return {
    'README.md': `# ${title}\n\nStandalone ejected JD Edwards EnterpriseOne Classic Page app (\`${slug}\`).\n\nAll dependencies in \`package.json\` use pinned semver versions (no \`workspace:*\` or \`catalog:\` specifiers) so this project builds outside the Rondo monorepo.\n\n\`\`\`bash\npnpm install\npnpm run build\n\`\`\`\n`,
    'package.json': `${JSON.stringify(
      {
        name: slug,
        version: '0.1.0',
        private: true,
        type: 'module',
        scripts: {
          build: 'vp build',
          dev: 'vp dev',
          preview: 'vp preview',
          verify: VERIFY_COMMAND,
        },
        dependencies: {
          '@tamesystems/rondo-host': vers.host,
          '@tamesystems/rondo-stacks': vers.stacks,
          '@tamesystems/rondo-ui': vers.ui,
          remix: vers.remix,
        },
        devDependencies: {
          '@tamesystems/rondo-packager': vers.packager,
          'happy-dom': vers.happyDom,
          'vite-plus': vers.vitePlus,
        },
      },
      null,
      2,
    )}\n`,
    'vite.config.ts': `import { defineConfig } from 'vite-plus'

import { aisProxy, buildVersion, classicPageEntry, versionMeta } from '@tamesystems/rondo-packager/vite'

import { parseConfig } from './app/${slug}/config.ts'

export default defineConfig(({ mode, command }) => {
  const version = buildVersion(command, import.meta.dirname, ${JSON.stringify(title)})
  return {
    base: './',
    plugins: [versionMeta(${JSON.stringify(slug)}, version), classicPageEntry()],
    define: { ${versionDefine}: JSON.stringify(version) },
    oxc: {
      jsx: { runtime: 'automatic', importSource: 'remix/component' },
    },
    server: {
      proxy: aisProxy(mode, [import.meta.dirname], parseConfig),
    },
    preview: {
      open: '/home.html',
    },
    build: {
      target: 'es2024',
    },
  }
})
`,
    'index.html': `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${title}</title>
    <link rel="icon" href="./favicon.svg" type="image/svg+xml" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/app/main.tsx"></script>
  </body>
</html>
`,
    'public/favicon.svg': FAVICON_SVG,
    'tsconfig.json': `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2024',
          module: 'ESNext',
          moduleResolution: 'bundler',
          strict: true,
          jsx: 'react-jsx',
          jsxImportSource: 'remix/component',
          allowImportingTsExtensions: true,
          noEmit: true,
        },
        include: ['app', 'vite.config.ts'],
      },
      null,
      2,
    )}\n`,
  }
}

function writeEjectedClassicPage(
  root: string,
  slug: string,
  spec: StackSpec,
  standalone: boolean,
): string[] {
  const embeddedSpec = {
    ...spec,
    initialState: Object.fromEntries(
      Object.entries(spec.initialState).map(([key, value]) => [key, value ?? null]),
    ),
  }
  const findings = lintStackSpecForPublish(embeddedSpec)
  if (hasLintErrors(findings)) {
    const errors = findings
      .filter((finding) => finding.severity === 'error')
      .map((finding) => `${finding.location}: ${finding.message}`)
    throw new Error(`Stack preflight failed: ${errors.join('; ')}`)
  }
  const prefix = standalone ? slug : `apps/${slug}`
  const appDir = join(root, prefix)
  if (existsSync(appDir)) {
    throw new Error(`${prefix} already exists.`)
  }
  const versionDefine = `__${slug.toUpperCase().replaceAll('-', '_')}_VERSION__`
  const baseConfig = standalone
    ? standaloneConfigFiles(slug, spec.meta.title, versionDefine, resolve('.'))
    : configFiles(slug, spec.meta.title, versionDefine)
  if (standalone) {
    const parsedPkg = JSON.parse(baseConfig['package.json'] ?? '{}') as Record<string, unknown>
    const hermetic = validateHermeticEjectPackageJson(parsedPkg)
    if (!hermetic.ok) {
      throw new Error(
        `Standalone eject package.json is not hermetic: ${hermetic.leakedSpecifiers.join('; ')}`,
      )
    }
  }
  const files = {
    ...baseConfig,
    ...appFiles(slug, embeddedSpec, versionDefine),
    ...verificationFiles(slug, embeddedSpec, standalone),
  }
  const written: string[] = []
  for (const [relativePath, content] of Object.entries(files)) {
    const targetFile = join(appDir, relativePath)
    mkdirSync(dirname(targetFile), { recursive: true })
    writeFileSync(targetFile, content)
    written.push(`${prefix}/${relativePath}`)
  }
  return written
}

/** Ejects a validated StackSpec into a workspace-linked (or `--standalone` out-of-repo) Classic Page, Expo Android/iOS app, or Ignition 8.3 project. */
export function ejectStack({
  root,
  slug,
  spec,
  target = 'e1',
  androidPackage,
  defaultAisUrl,
  scannerPreset,
  ignitionProject,
  ignitionProfile,
  ignitionRoute,
  gatewayUrl,
  standalone = false,
}: EjectStackRequest): string[] {
  if (target === 'ignition') {
    return [
      ...ejectIgnitionStack({
        root,
        slug,
        spec,
        version: '0.0.0',
        projectName: ignitionProject,
        connectionProfile: ignitionProfile,
        pageRoute: ignitionRoute,
        gatewayUrl,
      }),
    ]
  }
  if (target === 'android' || target === 'ios') {
    return ejectAndroidStack({
      root,
      slug,
      spec,
      androidPackage,
      defaultAisUrl,
      scannerPreset,
    })
  }
  return writeEjectedClassicPage(root, slug, spec, standalone)
}

export interface WorkspaceDependencyValidationResult {
  readonly ok: boolean
  readonly workspaceFile: string
  readonly missingWorkspacePackages: readonly string[]
  readonly missingCatalogEntries: readonly string[]
  readonly errors: readonly string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readDeclaredDependencies(manifestPath: string): {
  readonly workspaceDeps: readonly string[]
  readonly catalogDeps: readonly string[]
} {
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (!isRecord(parsed)) {
    return { workspaceDeps: [], catalogDeps: [] }
  }
  const workspaceDeps: string[] = []
  const catalogDeps: string[] = []
  for (const sectionName of ['dependencies', 'devDependencies'] as const) {
    const section = parsed[sectionName]
    if (!isRecord(section)) {
      continue
    }
    for (const [dep, range] of Object.entries(section)) {
      if (typeof range !== 'string') {
        continue
      }
      if (range.startsWith('workspace:')) {
        workspaceDeps.push(dep)
      } else if (range.startsWith('catalog:')) {
        catalogDeps.push(dep)
      }
    }
  }
  return { workspaceDeps, catalogDeps }
}

function collectWorkspacePackageNames(root: string): Set<string> {
  const names = new Set<string>()
  const packagesDir = join(root, 'packages')
  if (!existsSync(packagesDir)) {
    return names
  }
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue
    }
    const pkgJson = join(packagesDir, entry.name, 'package.json')
    if (!existsSync(pkgJson)) {
      continue
    }
    const parsed: unknown = JSON.parse(readFileSync(pkgJson, 'utf8'))
    if (isRecord(parsed) && typeof parsed['name'] === 'string') {
      names.add(parsed['name'])
    }
  }
  return names
}

function readWorkspaceYaml(workspaceFile: string): {
  readonly hasAppsGlob: boolean
  readonly catalog: Readonly<Record<string, unknown>>
} {
  const parsed: unknown = parseYaml(readFileSync(workspaceFile, 'utf8'))
  if (!isRecord(parsed)) {
    return { hasAppsGlob: false, catalog: {} }
  }
  const packages = Array.isArray(parsed['packages']) ? parsed['packages'] : []
  const hasAppsGlob = packages.some((entry) => entry === 'apps/*' || entry === 'apps/**')
  const catalog = isRecord(parsed['catalog']) ? parsed['catalog'] : {}
  return { hasAppsGlob, catalog }
}

/**
 * Validates that an ejected Classic Page app's `workspace:*` and `catalog:` dependencies
 * resolve inside the enclosing pnpm monorepo workspace at `root`.
 */
export function validateClassicPageWorkspaceDependencies(
  root: string,
  slug: string,
): WorkspaceDependencyValidationResult {
  const workspaceFile = join(root, 'pnpm-workspace.yaml')
  const manifestPath = join(root, 'apps', slug, 'package.json')
  if (!existsSync(manifestPath)) {
    return {
      ok: false,
      workspaceFile,
      missingWorkspacePackages: [],
      missingCatalogEntries: [],
      errors: [`Ejected manifest not found at ${manifestPath}.`],
    }
  }
  const { workspaceDeps, catalogDeps } = readDeclaredDependencies(manifestPath)
  if (!existsSync(workspaceFile)) {
    return {
      ok: false,
      workspaceFile,
      missingWorkspacePackages: workspaceDeps,
      missingCatalogEntries: catalogDeps,
      errors: [
        `pnpm-workspace.yaml was not found at ${root}. Ejected Classic Page workspace:* (${workspaceDeps.join(', ')}) and catalog: (${catalogDeps.join(', ')}) dependencies resolve only inside the Rondo monorepo workspace unless replaced with published package versions.`,
      ],
    }
  }
  const errors: string[] = []
  const { hasAppsGlob, catalog } = readWorkspaceYaml(workspaceFile)
  if (!hasAppsGlob) {
    errors.push(`pnpm-workspace.yaml at ${root} does not include "apps/*" in packages.`)
  }
  const availablePackages = collectWorkspacePackageNames(root)
  const missingWorkspacePackages = workspaceDeps.filter((dep) => !availablePackages.has(dep))
  if (missingWorkspacePackages.length > 0) {
    errors.push(
      `Missing workspace:* packages under ${join(root, 'packages')}: ${missingWorkspacePackages.join(', ')}.`,
    )
  }
  const missingCatalogEntries = catalogDeps.filter(
    (dep) => typeof catalog[dep] !== 'string' || catalog[dep].trim() === '',
  )
  if (missingCatalogEntries.length > 0) {
    errors.push(
      `Missing catalog: entries in pnpm-workspace.yaml: ${missingCatalogEntries.join(', ')}.`,
    )
  }
  return {
    ok: errors.length === 0,
    workspaceFile,
    missingWorkspacePackages,
    missingCatalogEntries,
    errors,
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

async function main(): Promise<void> {
  const parsed = parseEjectArgs(process.argv.slice(2))
  if (typeof parsed === 'string') {
    process.stderr.write(`${parsed}\n`)
    process.exit(1)
  }
  const rawSpec = loadSpec(parsed.source)
  const compiled = await compileExecutablePlanAsync(rawSpec)
  if (!compiled.ok) {
    process.stderr.write(`${compiled.message}\n`)
    process.exit(1)
  }
  const spec = compiled.plan.spec
  const target = parsed.target ?? 'e1'
  const root = resolve('.')
  const written = ejectStack({
    root,
    slug: parsed.slug,
    spec,
    target,
    androidPackage: parsed.androidPackage,
    defaultAisUrl: parsed.aisUrl,
    scannerPreset: parsed.scannerPreset,
    ignitionProject: parsed.ignitionProject,
    ignitionProfile: parsed.ignitionProfile,
    ignitionRoute: parsed.ignitionRoute,
    gatewayUrl: parsed.gatewayUrl,
    standalone: parsed.standalone,
  })
  if (parsed.standalone) {
    process.stdout.write(
      `Ejected standalone "${spec.meta.title}" (${target}) to ${parsed.slug}/ (${written.length} files, zero workspace:*/catalog: dependencies).\n`,
    )
    return
  }
  if (target === 'ignition') {
    process.stdout.write(
      `Ejected Ignition 8.3 project "${spec.meta.title}" to projects/${parsed.slug} (${written.length} files).\n`,
    )
    process.stdout.write(
      `Next: import projects/${parsed.slug} into Ignition 8.3 Designer or run node projects/${parsed.slug}/push-to-gateway.mjs\n`,
    )
    return
  }
  process.stdout.write(
    `Ejected "${spec.meta.title}" (${target}) to apps/${parsed.slug} (${written.length} files).\n`,
  )
  if (target === 'android' || target === 'ios') {
    process.stdout.write(
      `Next: pnpm install && pnpm --filter @tamesystems/rondo-${parsed.slug} prebuild && pnpm --filter @tamesystems/rondo-${parsed.slug} ${target}\n`,
    )
    return
  }
  const validation = validateClassicPageWorkspaceDependencies(root, parsed.slug)
  if (!validation.ok) {
    process.stderr.write(
      `Workspace dependency validation failed:\n${validation.errors.join('\n')}\n`,
    )
    process.exit(1)
  }
  process.stdout.write(
    `Note: apps/${parsed.slug}/package.json uses workspace:* and catalog: dependencies that resolve inside this monorepo workspace (see apps/${parsed.slug}/README.md).\n`,
  )
  process.stdout.write(
    `Next (from monorepo root): pnpm install && pnpm --filter @tamesystems/rondo-${parsed.slug} build && node scripts/package-classic-page.ts ${parsed.slug}\n`,
  )
}

if (import.meta.main) {
  await main()
}
