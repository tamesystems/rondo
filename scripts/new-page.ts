import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

// Scaffolds a new EnterpriseOne Classic Page app under `apps/<slug>/`, wired to
// `@tamesystems/rondo-host`, `@tamesystems/rondo-ui`, and `@tamesystems/rondo-packager`.
// Usage: pnpm page:new <slug> ["Page Title"]

const SLUG_PATTERN = /^[a-z][a-z0-9-]*$/

export interface ScaffoldRequest {
  readonly root: string
  readonly slug: string
  readonly title: string
}

export function defaultTitleFor(slug: string): string {
  return slug
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

export function parsePageArgs(args: readonly string[]): { slug: string; title: string } | string {
  const [slug, title, extra] = args
  if (slug === undefined || extra !== undefined) {
    return 'Usage: pnpm page:new <slug> ["Page Title"]'
  }
  if (!SLUG_PATTERN.test(slug)) {
    return `"${slug}" must be lowercase letters, digits, and hyphens (starting with a letter).`
  }
  const cleanTitle = title?.trim()
  return {
    slug,
    title: cleanTitle && cleanTitle !== '' ? cleanTitle : defaultTitleFor(slug),
  }
}

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="6" fill="#111111" />
  <path d="M9 11h14M9 16h10M9 21h14" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round" />
</svg>
`

function configFiles(slug: string, title: string, versionDefine: string): Record<string, string> {
  return {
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
        },
        dependencies: {
          '@tamesystems/rondo-host': 'workspace:*',
          '@tamesystems/rondo-ui': 'workspace:*',
          remix: 'catalog:',
        },
        devDependencies: {
          '@tamesystems/rondo-packager': 'workspace:*',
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
  const version = buildVersion(command, REPO_ROOT, '${title}')
  return {
    base: './',
    plugins: [versionMeta('${slug}', version), classicPageEntry()],
    define: { ${versionDefine}: JSON.stringify(version) },
    resolve: {
      alias: {
        '@tamesystems/rondo-host/testing': resolve(REPO_ROOT, 'packages/rondo-host/src/testing.ts'),
        '@tamesystems/rondo-host': resolve(REPO_ROOT, 'packages/rondo-host/src/index.ts'),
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

function appComponent(title: string): string {
  return `import { css, type Handle } from 'remix/component'

import { connectHost, createHttpOrchestrationClient, findHost, type EnterpriseOne } from '@tamesystems/rondo-host'
import { Button, card, Icon, PageHeader, PageShell, requestRender, StateScreen } from '@tamesystems/rondo-ui'

import { buildVersion, config } from './app-config.ts'

function connect(): EnterpriseOne | undefined {
  const host = findHost()
  if (host) {
    return connectHost(host)
  }
  if (import.meta.env.DEV && config.aisProxyPath) {
    return {
      client: createHttpOrchestrationClient(config.aisProxyPath),
      user: { userId: config.devUserId ?? 'DEVELOPMENT USERID' },
    }
  }
  return undefined
}

export function PageApp(handle: Handle) {
  let e1: EnterpriseOne | undefined
  let error: string | undefined
  try {
    e1 = connect()
    if (e1 === undefined) {
      error = 'Open ${title} from JD Edwards EnterpriseOne to continue.'
    }
  } catch (caught: unknown) {
    error = caught instanceof Error ? caught.message : String(caught)
    requestRender(handle)
  }

  return () => (
    <PageShell
      header={<PageHeader title="${title}" version={buildVersion} user={e1?.user} />}
    >
      {error ? (
        <StateScreen
          icon="alert"
          tone="warning"
          title="Open ${title} from JD Edwards"
          message={error}
          actions={
            <Button variant="primary" onPress={() => window.location.reload()}>
              <Icon name="rotate" />
              Reload
            </Button>
          }
        />
      ) : (
        <section mix={[card, css({ padding: '20px 24px' })]}>
          <p mix={css({ margin: 0, fontSize: '14px' })}>
            Signed in as <strong>{e1?.user.userId}</strong>
          </p>
        </section>
      )}
    </PageShell>
  )
}
`
}

function appFiles(slug: string, title: string, versionDefine: string): Record<string, string> {
  return {
    'app/main.tsx': `import { createRoot } from 'remix/component'

import { assert, describeError } from '@tamesystems/rondo-host'
import { configureRenderFailure, showRenderFailure } from '@tamesystems/rondo-ui'

import { PageApp } from './${slug}/App.tsx'

configureRenderFailure({
  id: '${slug}-render-failure',
  label: '${title}',
  message: '${title} hit an error. Reload the page.',
})

try {
  const container = document.getElementById('${slug}')
  assert(container !== null, 'the page has an app container')
  const root = createRoot(container)
  let failed = false
  root.addEventListener('error', (event) => {
    failed = true
    console.error('${title} error:', describeError(event.error))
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
  console.error('${title}: could not start.', describeError(error))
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
    [`app/${slug}/App.tsx`]: appComponent(title),
    [`app/${slug}/App.test.tsx`]: `// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { PageApp } from './App.tsx'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('${title}', () => {
  it('explains how to open the page when EnterpriseOne is absent', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<PageApp />)
    root.flush()
    expect(container.textContent).toContain('Open ${title} from JD Edwards EnterpriseOne')
    root.dispose()
  })
})
`,
  }
}

function pageFiles(slug: string, title: string): Record<string, string> {
  const versionDefine = `__${slug.toUpperCase().replaceAll('-', '_')}_VERSION__`
  return {
    ...configFiles(slug, title, versionDefine),
    ...appFiles(slug, title, versionDefine),
  }
}

export function scaffoldPage({ root, slug, title }: ScaffoldRequest): string[] {
  const appDir = join(root, 'apps', slug)
  if (existsSync(appDir)) {
    throw new Error(`apps/${slug} already exists.`)
  }
  const files = pageFiles(slug, title)
  const written: string[] = []
  for (const [relativePath, content] of Object.entries(files)) {
    const target = join(appDir, relativePath)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
    written.push(`apps/${slug}/${relativePath}`)
  }
  return written
}

function main(): void {
  const parsed = parsePageArgs(process.argv.slice(2))
  if (typeof parsed === 'string') {
    process.stderr.write(`${parsed}\n`)
    process.exit(1)
  }
  const written = scaffoldPage({ root: resolve('.'), ...parsed })
  process.stdout.write(`Created apps/${parsed.slug} (${written.length} files).\n`)
  process.stdout.write(
    `Next: pnpm install && pnpm --filter @tamesystems/rondo-${parsed.slug} dev\nPackage: pnpm --filter @tamesystems/rondo-${parsed.slug} build && node scripts/package-classic-page.ts ${parsed.slug}\n`,
  )
}

if (import.meta.main) {
  main()
}
