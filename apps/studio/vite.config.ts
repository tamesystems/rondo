import { resolve } from 'node:path'

import { defineConfig } from 'vite-plus'

import {
  aisProxy,
  buildVersion,
  classicPageEntry,
  studioGatewayFromEnv,
  versionMeta,
} from '@tamesystems/rondo-packager/vite'

import { parseConfig } from './app/stacks/config.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../..')

export default defineConfig(({ mode, command }) => {
  const version = buildVersion(command, REPO_ROOT, 'Rondo Studio')
  const studioGateway = studioGatewayFromEnv(mode, [REPO_ROOT, import.meta.dirname])
  return {
    base: './',
    ...(command === 'serve' ? { envDir: REPO_ROOT } : {}),
    plugins: [
      versionMeta('studio', version),
      classicPageEntry(),
      ...(studioGateway ? [studioGateway] : []),
    ],
    define: { __STACKS_VERSION__: JSON.stringify(version) },
    resolve: {
      alias: {
        '@tamesystems/rondo-host/testing': resolve(REPO_ROOT, 'packages/rondo-host/src/testing.ts'),
        '@tamesystems/rondo-host': resolve(REPO_ROOT, 'packages/rondo-host/src/index.ts'),
        '@tamesystems/rondo-orchestrator/core': resolve(
          REPO_ROOT,
          'packages/rondo-orchestrator/src/core.ts',
        ),
        '@tamesystems/rondo-orchestrator': resolve(
          REPO_ROOT,
          'packages/rondo-orchestrator/src/index.ts',
        ),
        '@tamesystems/rondo-packager/android': resolve(
          REPO_ROOT,
          'packages/rondo-packager/src/android-project.ts',
        ),
        '@tamesystems/rondo-packager/browser': resolve(
          REPO_ROOT,
          'packages/rondo-packager/src/browser-zip.ts',
        ),
        '@tamesystems/rondo-packager/ignition': resolve(
          REPO_ROOT,
          'packages/rondo-packager/src/ignition-project.ts',
        ),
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
